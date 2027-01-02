package codex

import (
	"log"

	"github.com/coollabsio/jean/internal/chat/codex/internal/jv"
	"github.com/coollabsio/jean/internal/chat/codex/server"
	"github.com/coollabsio/jean/internal/chat/codex/transcript"
)

// snapshotItem is one tool item that recovery restores from a snapshot.
type snapshotItem struct {
	agentThreadID string // the sub-agent thread it came from, "" for the session's own
	item          any    // normalized
	finished      bool
}

func (i snapshotItem) historyLines() []string {
	return itemHistoryLines(i.item, i.finished, i.agentThreadID)
}

// readSubAgents collects the items of the recovery turn that name a
// sub-agent, and the tool items of these sub-agents and of theirs. An agent's
// item comes before the items of the agent. method reads the sub-agent thread:
//   - "thread/resume" also subscribes this connection to it. A new connection
//     gets no events of a sub-agent without it, and Codex then sends an
//     approval request that still waits again (verified with Codex 0.180).
//   - "thread/read" is for a turn that ended.
func readSubAgents(threadID string, snapshot any, turnID, method string) []snapshotItem {
	rootTurn := selectRecoveryTurn(snapshot, turnID)
	if rootTurn == nil {
		return nil
	}
	rootTurnID := jv.StrOr(rootTurn, "id", "")
	var items []snapshotItem
	seen := map[string]bool{threadID: true}
	var queue []string
	collect := func(agentThreadID string, turn any) {
		for _, raw := range jv.Arr(turn, "items") {
			item := transcript.NormalizeItemTypes(raw)
			agents := transcript.AgentThreadIDs(item)
			if agentThreadID == "" && len(agents) == 0 {
				continue // the session's own items have their own backfill
			}
			if !transcript.IsSubAgentToolItem(jv.StrOr(item, "type", "")) {
				continue
			}
			items = append(items, snapshotItem{agentThreadID, item, itemFinished(turn, item)})
			for _, id := range agents {
				if !seen[id] {
					seen[id] = true
					queue = append(queue, id)
				}
			}
		}
	}
	collect("", rootTurn)
	for len(queue) > 0 {
		agentThreadID := queue[0]
		queue = queue[1:]
		params := map[string]any{"threadId": agentThreadID}
		if method == "thread/resume" {
			// Link first: events can follow the response at once.
			server.LinkAgent(agentThreadID, threadID)
			params["persistExtendedHistory"] = true
		} else {
			params["includeTurns"] = true
		}
		agentSnapshot, err := server.SendRequest(method, params)
		if err != nil {
			log.Printf("Codex recovery: %s failed for sub-agent %s: %v", method, agentThreadID, err)
			continue
		}
		for _, turn := range subAgentTurns(agentSnapshot, rootTurnID) {
			collect(agentThreadID, turn)
		}
	}
	return items
}

// subAgentTurns are the turns that a sub-agent ran for the session's turn.
// Codex that does not name the root turn gives only the last one.
func subAgentTurns(snapshot any, rootTurnID string) []any {
	turns, _ := jv.AsArr(jv.Path(snapshot, "thread", "turns"))
	var own []any
	named := false
	for _, turn := range turns {
		if id, ok := jv.Str(turn, "rootTurnId"); ok {
			named = true
			if id == rootTurnID {
				own = append(own, turn)
			}
		}
	}
	if !named && len(turns) > 0 {
		return turns[len(turns)-1:]
	}
	return own
}

// backfillSubAgents writes the items that the run log does not have.
func backfillSubAgents(outputFile string, items []snapshotItem) {
	var lines []string
	for _, item := range items {
		lines = append(lines, item.historyLines()...)
	}
	if err := appendHistoryLines(outputFile, lines); err != nil {
		log.Printf("Failed to backfill Codex sub-agent calls: %v", err)
	}
}

// reattachSubAgents connects a turn that still runs to its sub-agents again
// and restores the calls that were missed.
func (s *turnState) reattachSubAgents(threadID, outputFile string, snapshot any, turnID string) {
	items := readSubAgents(threadID, snapshot, turnID, "thread/resume")
	backfillSubAgents(outputFile, items)
	for _, i := range items {
		params := map[string]any{"item": i.item}
		known := s.findTool(jv.StrOr(i.item, "id", "")) != nil
		if !known {
			s.handleNotification("item/started", params, i.agentThreadID)
		}
		// A known activity has no later state; a repeat would reset its agent.
		isActivity := jv.StrOr(i.item, "type", "") == "sub_agent_activity"
		if i.finished && !(known && isActivity) {
			s.handleNotification("item/completed", params, i.agentThreadID)
		}
	}
}
