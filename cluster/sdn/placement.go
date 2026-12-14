package sdn

import (
	"errors"
	"fmt"
)

// ObservedVNet is a caller-supplied inventory observation of a VNet on one
// node. MTU is the effective guest-facing MTU, not the physical uplink MTU.
type ObservedVNet struct {
	VNetID string
	NodeID string
	Type   ZoneType
	VLANID int
	VNI    int
	MTU    int
	Active bool
}

type PlacementState string

const (
	InventoryMatches PlacementState = "inventory-matches"
	NeedsInventory   PlacementState = "needs-inventory"
	PlacementBlocked PlacementState = "blocked"
)

type PlacementReview struct {
	State  PlacementState
	Reason string
}

// ReviewPlacement compares a destination observation with the declared VNet.
// A match is evidence only. It does not prove inventory freshness, guest
// reachability, firewall parity, or authorization to migrate.
func ReviewPlacement(c Config, vnetID, nodeID string, observed []ObservedVNet) (PlacementReview, error) {
	if err := Validate(c); err != nil {
		return PlacementReview{}, err
	}
	if nodeID == "" {
		return PlacementReview{}, errors.New("destination node is required")
	}
	for _, vnet := range c.VNets {
		if vnet.ID != vnetID {
			continue
		}
		for _, zone := range c.Zones {
			if zone.ID == vnet.ZoneID {
				return reviewObservedVNet(zone, vnet, nodeID, observed), nil
			}
		}
	}
	return PlacementReview{}, fmt.Errorf("%w: unknown VNet", ErrInvalid)
}

func reviewObservedVNet(zone Zone, vnet VNet, nodeID string, observed []ObservedVNet) PlacementReview {
	member := false
	for _, node := range zone.Nodes {
		if node == nodeID {
			member = true
			break
		}
	}
	if !member {
		return PlacementReview{PlacementBlocked, "destination-outside-zone"}
	}
	var match *ObservedVNet
	for i := range observed {
		entry := &observed[i]
		if entry.NodeID != nodeID || entry.VNetID != vnet.ID {
			continue
		}
		if match != nil {
			return PlacementReview{NeedsInventory, "ambiguous-observations"}
		}
		match = entry
	}
	if match == nil {
		return PlacementReview{NeedsInventory, "destination-vnet-not-observed"}
	}
	switch {
	case !match.Active:
		return PlacementReview{PlacementBlocked, "destination-vnet-inactive"}
	case match.Type != zone.Type || match.VLANID != vnet.VLANID || match.VNI != vnet.VNI:
		return PlacementReview{PlacementBlocked, "encapsulation-mismatch"}
	case match.MTU <= 0:
		return PlacementReview{NeedsInventory, "destination-mtu-not-observed"}
	case match.MTU < zone.MTU:
		return PlacementReview{PlacementBlocked, "destination-mtu-too-small"}
	default:
		return PlacementReview{InventoryMatches, "destination-observation-matches"}
	}
}
