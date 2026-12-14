package srm

import (
	"errors"
	"reflect"
	"testing"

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
