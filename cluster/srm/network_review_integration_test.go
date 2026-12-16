package srm

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
			if err := json.NewDecoder(resp.Body).Decode(&view); err != nil {
				t.Fatal(err)
			}
			if resp.StatusCode != 200 || resp.Header.Get("Cache-Control") != "no-store" || !view.EvidenceOnly || len(view.Nodes) != 2 {
				t.Fatalf("unexpected evidence response: status %d, %+v", resp.StatusCode, view)
			}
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
