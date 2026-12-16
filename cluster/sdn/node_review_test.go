package sdn

import (
	"errors"
	"reflect"
	"testing"
	"time"
)

func TestReviewNodesKeepsSingleAndMixedClusterMembershipSeparate(t *testing.T) {
	c := Config{
		Zones: []Zone{{ID: "local", Type: Simple, Nodes: []string{"node-b"}, MTU: 1500},
			{ID: "site", Type: VLAN, Nodes: []string{"node-b", "node-a"}, MTU: 1500}},
		VNets: []VNet{{ID: "staff", ZoneID: "site", VLANID: 22}, {ID: "management", ZoneID: "local"}},
	}
	now := time.Unix(10000, 0)
	observed := []TimedObservation{
		{ObservedVNet{VNetID: "staff", NodeID: "node-a", Type: VLAN, VLANID: 22, MTU: 1500, Active: true}, now},
		{ObservedVNet{VNetID: "staff", NodeID: "node-b", Type: VLAN, VLANID: 23, MTU: 1500, Active: true}, now},
		{ObservedVNet{VNetID: "management", NodeID: "node-c", Type: Simple, MTU: 1500, Active: true}, now},
	}
	want := []NodeReview{
		{"node-a", []NodeNetworkReview{{"staff", "site", PlacementReview{InventoryMatches, "destination-observation-matches"}}}},
		{"node-b", []NodeNetworkReview{
			{"management", "local", PlacementReview{NeedsInventory, "destination-vnet-not-observed"}},
			{"staff", "site", PlacementReview{PlacementBlocked, "encapsulation-mismatch"}},
		}},
	}
	for i := 0; i < 3; i++ {
		got, err := ReviewNodes(c, observed, now, time.Minute)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("got %+v, %v; want %+v", got, err, want)
		}
	}
	if c.Zones[1].Nodes[0] != "node-b" || c.VNets[0].ID != "staff" || observed[1].Network.VLANID != 23 {
		t.Fatal("review mutated input")
	}
}

func TestReviewNodesWithholdsStaleFutureAndDuplicateEvidence(t *testing.T) {
	c := sample()
	now := time.Unix(10000, 0)
	a := TimedObservation{ObservedVNet{VNetID: "prod", NodeID: "node2", Type: VXLAN, VNI: 10010, MTU: 1450, Active: true}, now}
	for _, scenario := range []struct {
		time   time.Time
		twice  bool
		reason string
	}{
		{now.Add(-2 * time.Minute), false, "destination-observation-stale"},
		{now.Add(time.Second), false, "observation-time-unverified"},
		{time.Time{}, false, "observation-time-unverified"},
		{now, true, "ambiguous-observations"},
	} {
		a.ObservedAt = scenario.time
		observed := []TimedObservation{a}
		if scenario.twice {
			observed = append(observed, a)
		}
		got, err := ReviewNodes(c, observed, now, time.Minute)
		if err != nil || got[1].Networks[0].Review != (PlacementReview{NeedsInventory, scenario.reason}) {
			t.Fatalf("got %+v, %v; want %s", got, err, scenario.reason)
		}
	}
	if _, err := ReviewNodes(c, nil, now, 0); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid age returned %v", err)
	}
	if _, err := ReviewNodes(c, make([]TimedObservation, 8193), now, time.Minute); !errors.Is(err, ErrInvalid) {
		t.Fatalf("oversized observation set returned %v", err)
	}
}
