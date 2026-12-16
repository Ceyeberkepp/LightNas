package srm

import (
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/Ceyeberkepp/LightNas/cluster/sdn"
)

func reviewFixture() (Plan, sdn.Config, RecoveryNetworkInventory) {
	return Plan{ID: "plan", ProtectedSite: "primary", RecoverySite: "recovery", Workloads: []Workload{
		{ID: "web", Kind: "container", Dependencies: []string{"db"}, TargetNode: "node-b", TargetVNet: "data"},
		{ID: "db", Kind: "vm", TargetNode: "node-a", TargetVNet: "data"},
	}}, sdn.Config{
		Zones: []sdn.Zone{{ID: "local", Type: sdn.VLAN, Nodes: []string{"node-a", "node-b"}, MTU: 1500}},
		VNets: []sdn.VNet{{ID: "data", ZoneID: "local", VLANID: 100}},
	}, RecoveryNetworkInventory{SiteID: "recovery", VNets: []sdn.ObservedVNet{
		{NodeID: "node-a", VNetID: "data", Type: sdn.VLAN, VLANID: 100, MTU: 1500, Active: true},
		{NodeID: "node-b", VNetID: "data", Type: sdn.VLAN, VLANID: 100, MTU: 1500, Active: true},
	}}
}

func TestNetworkDryRunPreservesDependencyOrder(t *testing.T) {
	p, config, inv := reviewFixture()
	got, err := DryRunWithNetworkInventory(p, config, inv)
	if err != nil || !reflect.DeepEqual(got.CandidateOrder, []string{"db", "web"}) {
		t.Fatalf("unexpected review: %+v, %v", got, err)
	}
	if len(got.NetworkReviews) != 2 || len(got.Warnings) == 0 {
		t.Fatalf("missing review evidence: %+v", got)
	}
}

func TestNetworkDryRunDoesNotReturnOrderWithIncompleteInventory(t *testing.T) {
	for _, tc := range []struct {
		name, reason string
		mutate       func(*RecoveryNetworkInventory)
	}{
		{"missing", "destination-vnet-not-observed", func(i *RecoveryNetworkInventory) { i.VNets = i.VNets[:1] }},
		{"ambiguous", "ambiguous-observations", func(i *RecoveryNetworkInventory) { i.VNets = append(i.VNets, i.VNets[1]) }},
		{"wrong VLAN", "encapsulation-mismatch", func(i *RecoveryNetworkInventory) { i.VNets[1].VLANID++ }},
		{"small MTU", "destination-mtu-too-small", func(i *RecoveryNetworkInventory) { i.VNets[1].MTU-- }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, config, inv := reviewFixture()
			tc.mutate(&inv)
			got, err := DryRunWithNetworkInventory(p, config, inv)
			if err != nil || len(got.CandidateOrder) != 0 || len(got.NetworkReviews) != 2 || got.NetworkReviews[1].Placement.Reason != tc.reason {
				t.Fatalf("unexpected review: %+v, %v", got, err)
			}
		})
	}
}

func TestNetworkDryRunRejectsWrongSiteAndUnknownVNet(t *testing.T) {
	p, config, inv := reviewFixture()
	inv.SiteID = p.ProtectedSite
	if _, err := DryRunWithNetworkInventory(p, config, inv); !errors.Is(err, ErrInvalid) {
		t.Fatalf("wrong-site inventory accepted: %v", err)
	}
	inv.SiteID = p.RecoverySite
	p.Workloads[0].TargetVNet = "not-declared"
	if _, err := DryRunWithNetworkInventory(p, config, inv); !errors.Is(err, ErrInvalid) || !errors.Is(err, sdn.ErrInvalid) {
		t.Fatalf("unknown VNet accepted: %v", err)
	}
}

func TestFreshNetworkDryRunWithholdsOrderWhenOneNodeEvidenceIsStale(t *testing.T) {
	p, config, legacy := reviewFixture()
	now := time.Unix(12000, 0)
	inventory := TimedRecoveryNetworkInventory{SiteID: legacy.SiteID}
	for _, n := range legacy.VNets {
		inventory.VNets = append(inventory.VNets, sdn.TimedObservation{Network: n, ObservedAt: now})
	}
	report, err := DryRunWithFreshNetworkInventory(p, config, inventory, now, time.Minute)
	if err != nil || !reflect.DeepEqual(report.CandidateOrder, []string{"db", "web"}) {
		t.Fatalf("fresh plan did not keep dependency order: %+v, %v", report, err)
	}
	inventory.VNets[1].ObservedAt = now.Add(-2 * time.Minute)
	report, err = DryRunWithFreshNetworkInventory(p, config, inventory, now, time.Minute)
	if err != nil || len(report.CandidateOrder) != 0 || len(report.NetworkReviews) != 2 ||
		report.NetworkReviews[1].Placement.Reason != "destination-observation-stale" {
		t.Fatalf("plan did not stop on stale evidence: %+v, %v", report, err)
	}
	inventory.VNets[1].ObservedAt = now.Add(time.Second)
	report, err = DryRunWithFreshNetworkInventory(p, config, inventory, now, time.Minute)
	if err != nil || len(report.CandidateOrder) != 0 || report.NetworkReviews[1].Placement.Reason != "observation-time-unverified" {
		t.Fatalf("plan did not stop on future evidence: %+v, %v", report, err)
	}
	p.Workloads[0].TargetNode = "outside-site-zone"
	report, err = DryRunWithFreshNetworkInventory(p, config, inventory, now, time.Minute)
	if err != nil || len(report.CandidateOrder) != 0 || report.NetworkReviews[1].Placement.Reason != "destination-outside-zone" {
		t.Fatalf("plan did not stop on a node outside the zone: %+v, %v", report, err)
	}
	inventory.SiteID = p.ProtectedSite
	if _, err := DryRunWithFreshNetworkInventory(p, config, inventory, now, time.Minute); !errors.Is(err, ErrInvalid) {
		t.Fatalf("inventory from the wrong site accepted: %v", err)
	}
}
