package srm

import (
	"fmt"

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
	plan, err := DryRun(p)
	if err != nil {
		return NetworkDryRunReport{}, err
	}
	if inventory.SiteID != p.RecoverySite {
		return NetworkDryRunReport{}, fmt.Errorf("%w: inventory does not belong to the recovery site", ErrInvalid)
	}
	if err := sdn.Validate(config); err != nil {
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
			placement, err = sdn.ReviewPlacement(config, key.vnet, key.node, inventory.VNets)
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
