package sdn

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

const NodeNetworkReviewPath = "/v1/cluster/network/review"

type NodeReviewSnapshot struct {
	Config       Config
	Observations []TimedObservation
}

// NodeReviewSource supplies operator-approved inventory, not a scan based on
// caller-provided targets. ReadSnapshot must honor context cancellation.
type NodeReviewSource interface {
	ReadSnapshot(context.Context) (NodeReviewSnapshot, error)
}

// NodeNetworkAuthorizer must verify access to this cluster's read-only
// inventory. For a real appliance this is the signed-in administrator check;
// a bool supplied in request data is never authorization.
type NodeNetworkAuthorizer func(*http.Request) bool

type networkEvidence struct {
	VNetID string         `json:"vnetId"`
	ZoneID string         `json:"zoneId"`
	State  PlacementState `json:"state"`
	Reason string         `json:"reason"`
}
type nodeEvidence struct {
	NodeID   string            `json:"nodeId"`
	Networks []networkEvidence `json:"networks"`
}

// NewNodeReviewHandler provides only a snapshot view. It cannot apply network
// configuration, reach another node, move a guest or approve a recovery plan.
// The caller must mount it behind the appliance's authenticated management API.
func NewNodeReviewHandler(authorize NodeNetworkAuthorizer, source NodeReviewSource, now func() time.Time, maxAge time.Duration) (http.Handler, error) {
	if authorize == nil || source == nil || now == nil || maxAge <= 0 {
		return nil, fmt.Errorf("%w: node review requires authorization, inventory and a trusted clock", ErrInvalid)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path != NodeNetworkReviewPath {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !authorize(r) {
			http.Error(w, "cluster inventory access denied", http.StatusForbidden)
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery || r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
			http.Error(w, "node review does not accept parameters or a request body", http.StatusBadRequest)
			return
		}
		ctx, stop := context.WithTimeout(r.Context(), 3*time.Second)
		defer stop()
		snapshot, err := source.ReadSnapshot(ctx)
		if err != nil || ctx.Err() != nil {
			http.Error(w, "cluster inventory unavailable", http.StatusServiceUnavailable)
			return
		}
		review, err := ReviewNodes(snapshot.Config, snapshot.Observations, now(), maxAge)
		if err != nil {
			http.Error(w, "cluster inventory is incomplete or invalid", http.StatusServiceUnavailable)
			return
		}
		nodes := make([]nodeEvidence, 0, len(review))
		for _, node := range review {
			evidence := nodeEvidence{node.NodeID, make([]networkEvidence, 0, len(node.Networks))}
			for _, network := range node.Networks {
				evidence.Networks = append(evidence.Networks, networkEvidence{network.VNetID, network.ZoneID, network.Review.State, network.Review.Reason})
			}
			nodes = append(nodes, evidence)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(struct {
			EvidenceOnly bool           `json:"evidenceOnly"`
			Nodes        []nodeEvidence `json:"nodes"`
		}{true, nodes})
	}), nil
}
