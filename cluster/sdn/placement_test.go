package sdn

import (
	"errors"
	"testing"
)

func TestReviewPlacement(t *testing.T) {
	good := ObservedVNet{VNetID: "prod", NodeID: "node2", Type: VXLAN, VNI: 10010, MTU: 1450, Active: true}
	change := func(f func(*ObservedVNet)) []ObservedVNet {
		value := good
		f(&value)
		return []ObservedVNet{value}
	}
	for _, tc := range []struct {
		name, node string
		observed   []ObservedVNet
		state      PlacementState
		reason     string
	}{
		{"matching destination", "node2", []ObservedVNet{good}, InventoryMatches, "destination-observation-matches"},
		{"nonmember", "node3", []ObservedVNet{good}, PlacementBlocked, "destination-outside-zone"},
		{"another node's data", "node1", []ObservedVNet{good}, NeedsInventory, "destination-vnet-not-observed"},
		{"different VNet", "node2", change(func(v *ObservedVNet) { v.VNetID = "other" }), NeedsInventory, "destination-vnet-not-observed"},
		{"duplicate evidence", "node2", []ObservedVNet{good, good}, NeedsInventory, "ambiguous-observations"},
		{"inactive", "node2", change(func(v *ObservedVNet) { v.Active = false }), PlacementBlocked, "destination-vnet-inactive"},
		{"different VNI", "node2", change(func(v *ObservedVNet) { v.VNI++ }), PlacementBlocked, "encapsulation-mismatch"},
		{"different mode", "node2", change(func(v *ObservedVNet) { v.Type = VLAN }), PlacementBlocked, "encapsulation-mismatch"},
		{"missing MTU", "node2", change(func(v *ObservedVNet) { v.MTU = 0 }), NeedsInventory, "destination-mtu-not-observed"},
		{"small MTU", "node2", change(func(v *ObservedVNet) { v.MTU-- }), PlacementBlocked, "destination-mtu-too-small"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want := PlacementReview{tc.state, tc.reason}
			if got, err := ReviewPlacement(sample(), "prod", tc.node, tc.observed); err != nil || got != want {
				t.Fatalf("got %+v, %v; want %+v", got, err, want)
			}
		})
	}
}

func TestReviewPlacementVLANAndInvalidIntent(t *testing.T) {
	config := sample()
	config.Zones[0].Type = VLAN
	config.VNets[0].VNI, config.VNets[0].VLANID = 0, 27
	observed := []ObservedVNet{{VNetID: "prod", NodeID: "node2", Type: VLAN, VLANID: 28, MTU: 1450, Active: true}}
	result, err := ReviewPlacement(config, "prod", "node2", observed)
	if err != nil || result.Reason != "encapsulation-mismatch" {
		t.Fatalf("wrong VLAN was not detected: %+v %v", result, err)
	}
	if _, err := ReviewPlacement(config, "unknown", "node2", nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unknown VNet accepted: %v", err)
	}
	config.VNets[0].VLANID = 4095
	if _, err := ReviewPlacement(config, "prod", "node2", observed); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid configuration accepted: %v", err)
	}
}
