//! Answers for the decisions that can follow on the solved street, read from the solve already run, so a caller can
//! answer the next decisions of the street without solving again (self-play cache).

use std::collections::VecDeque;

use dcfr_solver::cfr::SubgameSolver;
use dcfr_solver::game::{Action, BetSize, GameState, NodeType};
use serde_json::{json, Map, Value};

use crate::request::SolveRequest;
use crate::solve::{bet_config, combo_answer};

/// Upper bound on exported nodes; each costs one EV traversal of its subtree.
pub const MAX_EXPORT_NODES: u8 = 24;
/// Upper bound on exported combos (one per seat of a six-handed table).
pub const MAX_EXPORT_COMBOS: usize = 6;
/// Natively, exports stop once the solve's time budget is exceeded by this much; the server kills the adapter 10 s
/// past the budget, and the requested node's answer must not be lost to optional extras.
const EXPORT_SLACK_MS: u64 = 1000;

/// Whether more nodes may still be exported: natively until the budget plus slack has passed since `started`;
/// wasm has no clock here and relies on the node cap (a slow export only costs the user's own tab).
pub(crate) struct ExportClock {
    #[cfg(all(panic = "unwind", not(target_arch = "wasm32")))]
    deadline: Option<std::time::Instant>,
}

impl ExportClock {
    /// Call before the solve starts, so the deadline covers the solve and the export together.
    pub(crate) fn start(_budget_ms: Option<u32>) -> ExportClock {
        ExportClock {
            #[cfg(all(panic = "unwind", not(target_arch = "wasm32")))]
            deadline: _budget_ms.map(|budget| std::time::Instant::now() + std::time::Duration::from_millis(u64::from(budget) + EXPORT_SLACK_MS)),
        }
    }

    fn has_time(&self) -> bool {
        #[cfg(all(panic = "unwind", not(target_arch = "wasm32")))]
        if let Some(deadline) = self.deadline {
            return std::time::Instant::now() < deadline;
        }
        true
    }
}

/// Which later nodes to answer and for which combos (original combo index, "AhKd").
pub struct Export {
    pub combos: Vec<(usize, String)>,
    pub max_nodes: u8,
}

/// The step format of the request's `history`, so a caller can match a node to the actions it observed.
fn step(action: Action) -> Option<Value> {
    Some(match action {
        Action::Check => json!({"action": "check"}),
        Action::Call => json!({"action": "call"}),
        Action::Fold => json!({"action": "fold"}),
        Action::AllIn => json!({"action": "allin"}),
        Action::Bet(BetSize::Frac(numerator, denominator)) => json!({"action": "bet", "size": [numerator, denominator]}),
        Action::Bet(BetSize::Bb(_)) => return None,
    })
}

/// Decision nodes after `request.history` that are still on the solved street, breadth first, at most `limit`.
/// The walk replays the game rules because the solver's node index does not separate streets (dealt cards are not
/// part of an action sequence).
pub(crate) fn street_nodes(request: &SolveRequest, limit: usize) -> Vec<Vec<Action>> {
    let mut root = GameState::new_postflop(request.street, request.pot, request.stacks, request.board);
    root.bet_config = Some(bet_config(request));
    let start = request.history.iter().fold(root, |state, action| state.apply(*action));
    let mut queue = VecDeque::from([(request.history.clone(), start)]);
    let mut found = Vec::new();
    while let Some((sequence, state)) = queue.pop_front() {
        for action in state.actions() {
            let next = state.apply(action);
            if next.street != request.street || !matches!(next.node_type(), NodeType::Decision(_)) {
                continue;
            }
            if found.len() >= limit {
                return found;
            }
            let mut child = sequence.clone();
            child.push(action);
            found.push(child.clone());
            queue.push_back((child, next));
        }
    }
    found
}

/// `[{history, player, answers: {"AhKd": answer}}]` for the later nodes on this street where an exported combo is in
/// the acting player's range. Nodes no exported combo can reach are left out without an EV traversal, and nodes still
/// waiting when `clock` runs out are left out too (nearest first, as the walk is breadth first).
pub(crate) fn export_street(solver: &SubgameSolver, request: &SolveRequest, export: &Export, clock: &ExportClock) -> Result<Value, String> {
    let mut nodes = Vec::new();
    for history in street_nodes(request, export.max_nodes as usize) {
        if !clock.has_time() {
            break;
        }
        let player = solver.get_player(&history).ok_or("an exported node is missing from the solver tree")?;
        let weights = &request.ranges[player as usize].weights;
        let combos: Vec<&(usize, String)> = export.combos.iter().filter(|(combo, _)| weights[*combo].is_finite() && weights[*combo] > 0.0).collect();
        let Some(steps) = history[request.history.len()..].iter().map(|action| step(*action)).collect::<Option<Vec<_>>>() else { continue };
        if combos.is_empty() {
            continue;
        }
        let strategy = solver.get_strategy(&history).ok_or("strategy is unavailable at an exported node")?;
        let action_evs = solver.compute_action_evs(&history, player).ok_or("action EVs are unavailable at an exported node")?;
        let mut answers = Map::new();
        for (combo, cards) in combos {
            answers.insert(cards.clone(), combo_answer(&strategy, &action_evs, *combo)?);
        }
        // `steps` follow the request's own history, which the caller already knows.
        nodes.push(json!({"steps": steps, "player": if player == 0 { "oop" } else { "ip" }, "answers": answers}));
    }
    Ok(Value::Array(nodes))
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use crate::SolveOptions;

    const OPTIONS: SolveOptions = SolveOptions { source: "test", max_tree_bytes: 512 * 1024 * 1024 };

    fn river(extra: &str) -> Value {
        let request = format!(r#"{{"board":"KsTd7c4h2s","hero":"AsAd","oopRange":"AA,KQs,72o","ipRange":"KK,QJs,65s","pot":1000,"stacks":[5000,5000],"iterations":100,"betSizes":[[[1,2]],[[1,1]]],"maxRaises":2{extra}}}"#);
        serde_json::from_str(&crate::solve_json(&request, OPTIONS)).unwrap()
    }

    #[test]
    fn exports_later_nodes_of_the_street_with_the_same_answers_as_a_fresh_solve() {
        let output = river(r#","export":{"combos":["AsAd","KhKd"],"maxNodes":24}"#);
        assert_eq!(output["ok"], true, "{output}");
        let nodes = output["result"]["streetNodes"].as_array().unwrap();
        let first: Vec<&Value> = nodes.iter().map(|node| &node["steps"]).collect();
        assert!(first.contains(&&serde_json::json!([{"action": "check"}])));
        assert!(first.contains(&&serde_json::json!([{"action": "bet", "size": [1, 2]}])));
        // Nothing past the river: a call or check-check ends the street, so no exported line contains them mid-way.
        for node in nodes {
            let steps = node["steps"].as_array().unwrap();
            assert!(steps.iter().all(|step| step["action"] != "call" && step["action"] != "fold"), "{steps:?}");
        }
        let after_check = nodes.iter().find(|node| node["steps"] == serde_json::json!([{"action": "check"}])).unwrap();
        assert_eq!(after_check["player"], "ip");
        // The IP combo is answered there; the OOP combo is not in IP's range.
        assert!(after_check["answers"]["KhKd"]["strategy"].is_array());
        assert!(after_check["answers"].get("AsAd").is_none());
        // Answers are those of the same deterministic solve asked at that node.
        let fresh = serde_json::from_str::<Value>(&crate::solve_json(r#"{"board":"KsTd7c4h2s","hero":"KhKd","oopRange":"AA,KQs,72o","ipRange":"KK,QJs,65s","pot":1000,"stacks":[5000,5000],"iterations":100,"betSizes":[[[1,2]],[[1,1]]],"maxRaises":2,"history":[{"action":"check"}]}"#, OPTIONS)).unwrap();
        // Rayon may sum in another order, so values are compared within a tolerance.
        let (fresh_rows, cached_rows) = (fresh["result"]["details"].as_array().unwrap(), after_check["answers"]["KhKd"]["details"].as_array().unwrap());
        assert_eq!(fresh_rows.len(), cached_rows.len());
        for (fresh_row, cached_row) in fresh_rows.iter().zip(cached_rows) {
            assert_eq!(fresh_row["label"], cached_row["label"]);
            for field in ["frequency", "evChips"] {
                assert!((fresh_row[field].as_f64().unwrap() - cached_row[field].as_f64().unwrap()).abs() < 1e-3, "{field}: {fresh_row} vs {cached_row}");
            }
        }
    }

    #[test]
    fn caps_the_node_count_and_omits_the_field_without_export() {
        let output = river(r#","export":{"combos":["AsAd"],"maxNodes":1}"#);
        assert!(output["result"]["streetNodes"].as_array().unwrap().len() <= 1);
        assert!(river("")["result"].get("streetNodes").is_none());
    }

    #[test]
    fn rejects_bad_exports() {
        for export in [r#"{"combos":[],"maxNodes":4}"#, r#"{"combos":["AsAs"],"maxNodes":4}"#, r#"{"combos":["Ks2d"],"maxNodes":4}"#, r#"{"combos":["AsAd"],"maxNodes":0}"#, r#"{"combos":["AsAd"],"maxNodes":25}"#, r#"{"combos":["AsAd","AsAd","AsAd","AsAd","AsAd","AsAd","AsAd"],"maxNodes":4}"#] {
            let output = river(&format!(r#","export":{export}"#));
            assert_eq!(output["ok"], false, "{export}");
        }
    }
}
