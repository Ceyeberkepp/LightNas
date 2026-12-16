package srm

import (
	"fmt"
	"time"

	"github.com/Ceyeberkepp/LightNas/cluster/sdn"
)

// RecoveryNetworkInventory is caller-supplied evidence for one recovery site.
// This package does not collect or independently authenticate the inventory.
type RecoveryNetworkInventory struct {
	SiteID string
	VNets  []sdn.ObservedVNet
}

type WorkloadNetworkReview struct {
	WorkloadID string
	TargetNode string
	TargetVNet string
	Placement  sdn.PlacementReview
}

type NetworkDryRunReport struct {
	CandidateOrder []string
	NetworkReviews []WorkloadNetworkReview
	Warnings       []string
}

// DryRunWithNetworkInventory validates the plan and compares the recovery
// site's declared and observed networks. It returns a candidate dependency
// order only if all placements match the supplied evidence. It performs no
// live connectivity, fencing or entitlement checks and authorizes nothing.
func DryRunWithNetworkInventory(p Plan, config sdn.Config, inventory RecoveryNetworkInventory) (NetworkDryRunReport, error) {
	return reviewRecoveryNetworks(p, inventory.SiteID, func() (placementLookup, error) {
		if err := sdn.Validate(config); err != nil {
			return nil, err
		}
		return func(node, vnet string) (sdn.PlacementReview, error) {
			return sdn.ReviewPlacement(config, vnet, node, inventory.VNets)
		}, nil
	})
}

// TimedRecoveryNetworkInventory carries per-node evidence from the recovery
// site. Timestamps must come from the trusted inventory collector.
type TimedRecoveryNetworkInventory struct {
	SiteID string
	VNets  []sdn.TimedObservation
}

// DryRunWithFreshNetworkInventory applies the same checks as the legacy
// caller-supplied review plus an explicit evidence lifetime. It never changes
// networking or authorizes recovery actions.
func DryRunWithFreshNetworkInventory(p Plan, config sdn.Config, inventory TimedRecoveryNetworkInventory, now time.Time, maxAge time.Duration) (NetworkDryRunReport, error) {
	return reviewRecoveryNetworks(p, inventory.SiteID, func() (placementLookup, error) {
		nodes, err := sdn.ReviewNodes(config, inventory.VNets, now, maxAge)
		if err != nil {
			return nil, err
		}
		type target struct{ node, vnet string }
		reviews := map[target]sdn.PlacementReview{}
		for _, node := range nodes {
			for _, network := range node.Networks {
				reviews[target{node.NodeID, network.VNetID}] = network.Review
			}
		}
		vnets := map[string]bool{}
		for _, vnet := range config.VNets {
			vnets[vnet.ID] = true
		}
		return func(node, vnet string) (sdn.PlacementReview, error) {
			if !vnets[vnet] {
				return sdn.PlacementReview{}, fmt.Errorf("%w: unknown VNet", sdn.ErrInvalid)
			}
			if review, ok := reviews[target{node, vnet}]; ok {
				return review, nil
			}
			return sdn.PlacementReview{State: sdn.PlacementBlocked, Reason: "destination-outside-zone"}, nil
		}, nil
	})
}

type placementLookup func(node, vnet string) (sdn.PlacementReview, error)

func reviewRecoveryNetworks(p Plan, site string, prepare func() (placementLookup, error)) (NetworkDryRunReport, error) {
	plan, err := DryRun(p)
	if err != nil {
		return NetworkDryRunReport{}, err
	}
	if site != p.RecoverySite {
		return NetworkDryRunReport{}, fmt.Errorf("%w: inventory does not belong to the recovery site", ErrInvalid)
	}
	lookup, err := prepare()
	if err != nil {
		return NetworkDryRunReport{}, fmt.Errorf("%w: %w", ErrInvalid, err)
	}
	workloads := make(map[string]Workload, len(p.Workloads))
	for _, w := range p.Workloads {
		workloads[w.ID] = w
	}
	type target struct{ node, vnet string }
	placements := make(map[target]sdn.PlacementReview)
	result := NetworkDryRunReport{
		Warnings: append(plan.Warnings, "Review only: supplied inventory is not proof of current network reachability or authorization to fail over."),
	}
	allMatch := true
	for _, id := range plan.OrderedWorkloads {
		w := workloads[id]
		key := target{w.TargetNode, w.TargetVNet}
		placement, known := placements[key]
		if !known {
			placement, err = lookup(key.node, key.vnet)
			if err != nil {
				return NetworkDryRunReport{}, fmt.Errorf("%w: workload %q: %w", ErrInvalid, id, err)
			}
			placements[key] = placement
		}
		if placement.State != sdn.InventoryMatches {
			allMatch = false
		}
		result.NetworkReviews = append(result.NetworkReviews, WorkloadNetworkReview{id, w.TargetNode, w.TargetVNet, placement})
	}
	if allMatch {
		result.CandidateOrder = plan.OrderedWorkloads
	}
	return result, nil
}
