package acp

import (
	"encoding/json"

	"github.com/fanlv/sophia/backend/types/chatmessage"
)

type ResourceLink struct {
	URI  string `json:"uri"`
	Name string `json:"name"`
}

type PromptOutput struct {
	Links []ResourceLink
	Cost  *chatmessage.SessionCost
}

// TakePromptOutput runs after the prompt response, which is ordered after
// earlier notifications. Never download a file on the ACP read loop.
func (c *Conn) TakePromptOutput(sid SessionID, gen uint64) PromptOutput {
	c.client.mu.Lock()
	defer c.client.mu.Unlock()
	h := c.client.handlers[sid]
	if h == nil || h.gen != gen {
		return PromptOutput{}
	}
	out := h.output
	h.output = PromptOutput{}
	return out
}

func updateCost(raw json.RawMessage) *chatmessage.SessionCost {
	var usage struct {
		Cost *struct {
			Amount   *float64 `json:"amount"`
			Currency string   `json:"currency"`
		} `json:"cost"`
		Meta map[string]json.RawMessage `json:"_meta"`
	}
	if json.Unmarshal(raw, &usage) != nil || usage.Cost == nil || usage.Cost.Amount == nil || usage.Cost.Currency == "" {
		return nil
	}
	cost := &chatmessage.SessionCost{Amount: *usage.Cost.Amount, Currency: usage.Cost.Currency}
	if cost.Currency == "credits" {
		var m struct {
			Total *float64 `json:"totalCredits"`
			Delta *float64 `json:"deltaCredits"`
		}
		if json.Unmarshal(usage.Meta["io.github.fanlv.manus-acp/usage"], &m) == nil && m.Total != nil && *m.Total == cost.Amount {
			cost.Delta = m.Delta
		}
	}
	return cost
}
