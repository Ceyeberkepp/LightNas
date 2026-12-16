package sdn

import (
	"fmt"
	"sort"
	"time"
)

// TimedObservation is inventory evidence, not a routing change or proof that a
// network is ready to carry migrated guests. The caller owns trusted collection.
type TimedObservation struct {
	Network    ObservedVNet
	ObservedAt time.Time
}

type NodeNetworkReview struct {
	VNetID string
	ZoneID string
	Review PlacementReview
}

type NodeReview struct {
	NodeID   string
	Networks []NodeNetworkReview
}

// ReviewNodes builds a stable, read-only view of the declared placement on
// each node. Unknown, stale, future-dated and duplicate observations never
// become a positive match. No host discovery or network changes run here.
func ReviewNodes(c Config, observed []TimedObservation, now time.Time, maxAge time.Duration) ([]NodeReview, error) {
	const maxEntries = 8192
	if now.IsZero() || maxAge <= 0 || len(observed) > maxEntries ||
		len(c.Zones) > maxEntries || len(c.VNets) > maxEntries || len(c.Subnets) > maxEntries {
		return nil, fmt.Errorf("%w: invalid inventory clock or size", ErrInvalid)
	}
	if err := Validate(c); err != nil {
		return nil, err
	}

	type locator struct{ node, vnet string }
	type evidence struct {
		first     TimedObservation
		ambiguous bool
	}
	index := make(map[locator]evidence, len(observed))
	for _, entry := range observed {
		key := locator{entry.Network.NodeID, entry.Network.VNetID}
		if previous, exists := index[key]; exists {
			previous.ambiguous = true
			index[key] = previous
		} else {
			index[key] = evidence{first: entry}
		}
	}

	zones := make(map[string]Zone, len(c.Zones))
	nodes := make(map[string][]NodeNetworkReview)
	for _, zone := range c.Zones {
		zones[zone.ID] = zone
		for _, node := range zone.Nodes {
			if _, exists := nodes[node]; !exists {
				nodes[node] = []NodeNetworkReview{}
				if len(nodes) > maxEntries {
					return nil, fmt.Errorf("%w: too many nodes", ErrInvalid)
				}
			}
		}
	}
	pairs := 0
	for _, vnet := range c.VNets {
		zone := zones[vnet.ZoneID]
		for _, node := range zone.Nodes {
			pairs++
			if pairs > maxEntries {
				return nil, fmt.Errorf("%w: too many node/VNet memberships", ErrInvalid)
			}
			item, exists := index[locator{node, vnet.ID}]
			var review PlacementReview
			switch {
			case !exists:
				review = PlacementReview{NeedsInventory, "destination-vnet-not-observed"}
			case item.ambiguous:
				review = PlacementReview{NeedsInventory, "ambiguous-observations"}
			case item.first.ObservedAt.IsZero(), item.first.ObservedAt.After(now):
				review = PlacementReview{NeedsInventory, "observation-time-unverified"}
			case now.Sub(item.first.ObservedAt) > maxAge:
				review = PlacementReview{NeedsInventory, "destination-observation-stale"}
			default:
				review = reviewObservedVNet(zone, vnet, node, []ObservedVNet{item.first.Network})
			}
			nodes[node] = append(nodes[node], NodeNetworkReview{vnet.ID, zone.ID, review})
		}
	}
	result := make([]NodeReview, 0, len(nodes))
	for node, networks := range nodes {
		sort.Slice(networks, func(i, j int) bool { return networks[i].VNetID < networks[j].VNetID })
		result = append(result, NodeReview{node, networks})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].NodeID < result[j].NodeID })
	return result, nil
}
