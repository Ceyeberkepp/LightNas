package srm

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/Ceyeberkepp/LightNas/cluster/sdn"
)

type snapshotSource struct{ snapshot sdn.NodeReviewSnapshot }

func (s snapshotSource) ReadSnapshot(context.Context) (sdn.NodeReviewSnapshot, error) {
	return s.snapshot, nil
}

func TestNodeReviewAndRecoveryShareEvidenceOverHTTPS(t *testing.T) {
	now := time.Unix(17000, 0)
	for _, tc := range []struct {
		name   string
		adjust func([]sdn.TimedObservation) []sdn.TimedObservation
		reason string
	}{
		{"fresh", func(o []sdn.TimedObservation) []sdn.TimedObservation { return o }, ""},
		{"stale", func(o []sdn.TimedObservation) []sdn.TimedObservation {
			o[1].ObservedAt = now.Add(-2 * time.Minute)
			return o
		}, "destination-observation-stale"},
		{"missing", func(o []sdn.TimedObservation) []sdn.TimedObservation { return o[:1] }, "destination-vnet-not-observed"},
		{"wrong VLAN", func(o []sdn.TimedObservation) []sdn.TimedObservation { o[1].Network.VLANID++; return o }, "encapsulation-mismatch"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			plan, config, legacy := reviewFixture()
			observations := make([]sdn.TimedObservation, 0, len(legacy.VNets))
			for _, network := range legacy.VNets {
				observations = append(observations, sdn.TimedObservation{Network: network, ObservedAt: now})
			}
			observations = tc.adjust(observations)
			handler, err := sdn.NewNodeReviewHandler(func(r *http.Request) bool {
				name, pass, ok := r.BasicAuth()
				return ok && name == "fixture-admin" && pass == "fixture-password"
			}, snapshotSource{sdn.NodeReviewSnapshot{Config: config, Observations: observations}}, func() time.Time { return now }, time.Minute)
			if err != nil {
				t.Fatal(err)
			}
			srv := httptest.NewTLSServer(handler)
			defer srv.Close()
			req, err := http.NewRequest(http.MethodGet, srv.URL+sdn.NodeNetworkReviewPath, nil)
			if err != nil {
				t.Fatal(err)
			}
			req.SetBasicAuth("fixture-admin", "fixture-password")
			resp, err := srv.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			var view struct {
				EvidenceOnly bool `json:"evidenceOnly"`
				Nodes        []struct {
					NodeID   string `json:"nodeId"`
					Networks []struct {
						VNetID string             `json:"vnetId"`
						State  sdn.PlacementState `json:"state"`
						Reason string             `json:"reason"`
					} `json:"networks"`
				} `json:"nodes"`
			}
			var body bytes.Buffer
			if err := json.NewDecoder(io.TeeReader(resp.Body, &body)).Decode(&view); err != nil {
				t.Fatal(err)
			}
			if resp.StatusCode != 200 || resp.Header.Get("Cache-Control") != "no-store" || !view.EvidenceOnly || len(view.Nodes) != 2 {
				t.Fatalf("unexpected evidence response: status %d, %+v", resp.StatusCode, view)
			}
			t.Run("standard UI and denied refresh", func(t *testing.T) {
				node, err := exec.LookPath("node")
				if err != nil {
					t.Skip("Node is needed for the UI portion of the contract")
				}
				denied, err := srv.Client().Get(srv.URL + sdn.NodeNetworkReviewPath)
				if err != nil {
					t.Fatal(err)
				}
				denied.Body.Close()
				if denied.StatusCode != http.StatusForbidden {
					t.Fatalf("anonymous request status %d", denied.StatusCode)
				}
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				check := exec.CommandContext(ctx, node,
					filepath.Join("..", "..", "test-support", "cluster-evidence-http-fixture.mjs"), tc.name)
				check.Stdin = &body
				if output, err := check.CombinedOutput(); err != nil {
					t.Fatalf("UI contract failure: %v: %s", err, output)
				}
			})
			report, err := DryRunWithFreshNetworkInventory(plan, config, TimedRecoveryNetworkInventory{SiteID: legacy.SiteID, VNets: observations}, now, time.Minute)
			if err != nil {
				t.Fatal(err)
			}
			for _, check := range report.NetworkReviews {
				matched := false
				for _, node := range view.Nodes {
					if node.NodeID != check.TargetNode {
						continue
					}
					for _, network := range node.Networks {
						if network.VNetID != check.TargetVNet {
							continue
						}
						matched = true
						if network.State != check.Placement.State || network.Reason != check.Placement.Reason {
							t.Fatalf("network evidence disagreed with recovery: %+v vs %+v", network, check)
						}
					}
				}
				if !matched {
					t.Fatalf("target absent from evidence view: %+v", check)
				}
			}
			if tc.reason == "" {
				if !reflect.DeepEqual(report.CandidateOrder, []string{"db", "web"}) {
					t.Fatalf("dependency order lost: %+v", report)
				}
			} else if len(report.CandidateOrder) != 0 || report.NetworkReviews[1].Placement.Reason != tc.reason {
				t.Fatalf("unsafe target not rejected as expected: %+v", report)
			}
		})
	}
}
