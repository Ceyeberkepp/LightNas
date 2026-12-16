package sdn

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type readReview func(context.Context) (NodeReviewSnapshot, error)

func (f readReview) ReadSnapshot(ctx context.Context) (NodeReviewSnapshot, error) { return f(ctx) }

func TestNodeReviewHandlerRefusesNonAdminAndUntrustedRequestInput(t *testing.T) {
	calls := 0
	reader := readReview(func(context.Context) (NodeReviewSnapshot, error) {
		calls++
		return NodeReviewSnapshot{}, errnoUnexpectedRead
	})
	handler, err := NewNodeReviewHandler(func(r *http.Request) bool { return r.Header.Get("Fixture-Role") == "admin" }, reader, time.Now, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		method, url, role, body string
		want                    int
	}{
		{"GET", NodeNetworkReviewPath, "", "", 403},
		{"GET", NodeNetworkReviewPath, "viewer", "", 403},
		{"POST", NodeNetworkReviewPath, "admin", "", 405},
		{"HEAD", NodeNetworkReviewPath, "admin", "", 405},
		{"GET", NodeNetworkReviewPath + "?node=unapproved", "admin", "", 400},
		{"GET", NodeNetworkReviewPath, "admin", "inventory=untrusted", 400},
		{"GET", "/unrelated", "admin", "", 404},
	} {
		req := httptest.NewRequest(tc.method, tc.url, strings.NewReader(tc.body))
		req.Header.Set("Fixture-Role", tc.role)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != tc.want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%+v: status %d, headers %v", tc, w.Code, w.Header())
		}
	}
	if calls != 0 {
		t.Fatal("an invalid request reached the trusted inventory reader")
	}
	if _, err := NewNodeReviewHandler(nil, reader, time.Now, time.Minute); err == nil {
		t.Fatal("unprotected handler accepted")
	}
}

var errnoUnexpectedRead = errors.New("unexpected fixture read")

func TestNodeReviewHandlerReturnsNoStoreEvidenceOrUnavailable(t *testing.T) {
	now := time.Unix(12000, 0)
	offline := false
	handler, err := NewNodeReviewHandler(func(*http.Request) bool { return true }, readReview(func(ctx context.Context) (NodeReviewSnapshot, error) {
		if _, ok := ctx.Deadline(); !ok {
			t.Fatal("source read was not bounded")
		}
		if offline {
			return NodeReviewSnapshot{}, errors.New("fixture internal path")
		}
		return NodeReviewSnapshot{sample(), []TimedObservation{
			{ObservedVNet{VNetID: "prod", NodeID: "node1", Type: VXLAN, VNI: 10010, MTU: 1450, Active: true}, now.Add(-2 * time.Minute)},
			{ObservedVNet{VNetID: "prod", NodeID: "node2", Type: VXLAN, VNI: 10010, MTU: 1450, Active: true}, now},
		}}, nil
	}), func() time.Time { return now }, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest("GET", NodeNetworkReviewPath, nil))
	var result struct {
		EvidenceOnly bool           `json:"evidenceOnly"`
		Nodes        []nodeEvidence `json:"nodes"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || !result.EvidenceOnly ||
		len(result.Nodes) != 2 || result.Nodes[0].Networks[0].Reason != "destination-observation-stale" ||
		result.Nodes[1].Networks[0].State != InventoryMatches {
		t.Fatalf("unexpected response: %d %v %s", w.Code, w.Header(), w.Body)
	}
	offline = true
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest("GET", NodeNetworkReviewPath, nil))
	if w.Code != 503 || strings.Contains(w.Body.String(), "fixture internal path") {
		t.Fatalf("unavailable inventory was exposed as a result: %d %s", w.Code, w.Body)
	}
}
