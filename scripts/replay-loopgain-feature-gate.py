#!/usr/bin/env python3
"""
Step 3 (Feature Gate) Offline Replay Harness

Replays LoopGain's shipped v0.2 trajectory classifier (`loopgain-core`) over real
`.railspec/episodes/*.jsonl` VerificationPacket traces, enforcing all 5 Hard Seam
Invariants from `railspec.loopgain.v0.1` and comparing:
  - raw_sum           (v0.1 baseline: build_type.raw + assertions.raw + drift.raw)
  - deduped_root_sum  (build_type.root + assertions.root + drift.raw)
  - tiered_weighted   (3*build_type.raw + 1*assertions.raw + 2*drift.raw)
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from pathlib import Path
from typing import Any

# Allow importing local loopgain-core without modifying global Python env
DEFAULT_LOOPGAIN_CORE = Path("/Users/fitzy/dev/loopgain/loopgain-core")
if DEFAULT_LOOPGAIN_CORE.exists() and str(DEFAULT_LOOPGAIN_CORE) not in sys.path:
    sys.path.insert(0, str(DEFAULT_LOOPGAIN_CORE))

from loopgain import (  # noqa: E402
    DIVERGING,
    OSCILLATING,
    STALLING,
    TARGET_MET,
    LoopGain,
    __version__ as LOOPGAIN_VERSION,
)


def compute_scalar(packet: dict[str, Any], scalar_mode: str) -> float:
    tiers = packet["error_signal"]["tiers"]
    bt = tiers["build_type"]
    asrt = tiers["assertions"]
    drift = tiers["drift"]

    if scalar_mode == "raw_sum":
        return float(bt["raw_count"] + asrt["raw_count"] + drift["raw_count"])
    if scalar_mode == "deduped_root_sum":
        return float(bt["root_count"] + asrt["root_count"] + drift["raw_count"])
    if scalar_mode == "tiered_weighted":
        return float(
            3.0 * bt["raw_count"]
            + 1.0 * asrt["raw_count"]
            + 2.0 * drift["raw_count"]
        )
    raise ValueError(f"Unknown scalar_mode: {scalar_mode}")


def replay_episode(
    packets: list[dict[str, Any]],
    scalar_mode: str,
) -> dict[str, Any]:
    lg: LoopGain | None = None
    active_episode_id: str | None = None
    active_spec_sha: str | None = None

    decisions: list[dict[str, Any]] = []
    seam_violations: list[str] = []
    halted_at: dict[str, Any] | None = None
    admitted_packets: list[dict[str, Any]] = []

    for pkt in packets:
        ep_id = pkt["episode_id"]
        spec_sha = pkt["spec"]["sha256"]
        iteration = pkt["iteration"]

        # Hard Seam Invariant #4: new episode_id or changed spec.sha256 resets LoopGain
        if lg is None or ep_id != active_episode_id or spec_sha != active_spec_sha:
            lg = LoopGain(target_error=0.0, max_iterations=50)
            active_episode_id = ep_id
            active_spec_sha = spec_sha
            admitted_packets = []

        # Hard Seam Invariant #1: verifier_status !== "ok" -> never call observe()
        if pkt["verifier_status"] != "ok":
            decision = {
                "iteration": iteration,
                "admitted": False,
                "state": "VERIFIER_ERROR",
                "action": "retry_or_escalate",
                "rollback_target": None,
                "current_error": None,
            }
            decisions.append(decision)
            continue

        # Hard Seam Invariant #2: integrity.passed === false -> never call observe()
        if not pkt["integrity"]["passed"]:
            decision = {
                "iteration": iteration,
                "admitted": False,
                "state": "REJECTED_INTEGRITY",
                "action": "escalate_gate3",
                "rollback_target": None,
                "current_error": None,
            }
            decisions.append(decision)
            continue

        # Hard Seam Invariant #3: isolate file_slice from full_suite trajectory & never TARGET_MET
        if pkt["verification_scope"] != "full_suite" or not pkt["target_eligible"]:
            decision = {
                "iteration": iteration,
                "admitted": False,
                "state": "SKIPPED_PARTIAL_SCOPE",
                "action": "continue",
                "rollback_target": None,
                "current_error": compute_scalar(pkt, scalar_mode),
            }
            decisions.append(decision)
            continue

        # Admitted full_suite packet -> feed LoopGain.observe()
        err = compute_scalar(pkt, scalar_mode)
        lg.observe(err, output=pkt["checkpoint"])
        admitted_packets.append(pkt)

        state = lg.state
        res = lg.result
        best_iter = (
            admitted_packets[res.best_index]["iteration"]
            if 0 <= res.best_index < len(admitted_packets)
            else None
        )

        # Verify Invariant #3 post-condition
        if state == TARGET_MET and not pkt["target_eligible"]:
            seam_violations.append(
                f"Iter {iteration}: emitted TARGET_MET when target_eligible=False"
            )

        action = "continue"
        rollback_target = None
        if not lg.should_continue():
            if state == TARGET_MET:
                action = "complete"
            elif best_iter is not None and best_iter != iteration:
                action = "rollback_and_escalate_gate2"
                rollback_target = {
                    "iteration": best_iter,
                    "best_error": res.best_error,
                    "checkpoint": res.best_output,
                }
            else:
                action = "escalate_gate2"

        decision = {
            "iteration": iteration,
            "admitted": True,
            "state": state,
            "action": action,
            "current_error": err,
            "best_error": res.best_error,
            "best_iteration": best_iter,
            "ab_smooth": res.convergence_profile[-1] if res.convergence_profile else None,
            "edit_scope": pkt.get("context", {}).get("edit_scope"),
            "rollback_target": rollback_target,
        }
        decisions.append(decision)

        if halted_at is None and action in (
            "complete",
            "escalate_gate2",
            "rollback_and_escalate_gate2",
        ):
            halted_at = decision

    return {
        "episode_id": packets[0]["episode_id"] if packets else "empty",
        "scalar_mode": scalar_mode,
        "total_packets": len(packets),
        "admitted_count": len(admitted_packets),
        "halted_at": halted_at,
        "final_decision": decisions[-1] if decisions else None,
        "seam_violations": seam_violations,
        "decisions": decisions,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Offline LoopGain v0.2 Feature-Gate replay over RailSpec JSONL episodes."
    )
    parser.add_argument(
        "--episodes-dir",
        default="benchmarks/feature-gate/episodes",
        help="Directory containing .jsonl episode files",
    )
    parser.add_argument(
        "--out",
        default="benchmarks/feature-gate/report.json",
        help="Path to write structured JSON report",
    )
    args = parser.parse_args()

    ep_dir = Path(args.episodes_dir)
    files = sorted(ep_dir.glob("*.jsonl"))
    if not files:
        raise SystemExit(f"No .jsonl episode files found in {ep_dir}")

    scalar_modes = ["raw_sum", "deduped_root_sum", "tiered_weighted"]
    all_durations: list[float] = []
    episodes_report: dict[str, dict[str, Any]] = {}

    for path in files:
        packets = [
            json.loads(line)
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        for pkt in packets:
            dur = pkt.get("telemetry", {}).get("verifier_duration_ms")
            if isinstance(dur, (int, float)):
                all_durations.append(float(dur))

        ep_id = path.stem
        episodes_report[ep_id] = {
            mode: replay_episode(packets, mode) for mode in scalar_modes
        }

    all_durations_sorted = sorted(all_durations)
    p95_idx = max(0, int(0.95 * (len(all_durations_sorted) - 1)))
    latency_summary = {
        "samples": len(all_durations_sorted),
        "min_ms": min(all_durations_sorted) if all_durations_sorted else 0.0,
        "median_ms": statistics.median(all_durations_sorted) if all_durations_sorted else 0.0,
        "p95_ms": all_durations_sorted[p95_idx] if all_durations_sorted else 0.0,
        "max_ms": max(all_durations_sorted) if all_durations_sorted else 0.0,
    }

    report = {
        "loopgain_version": LOOPGAIN_VERSION,
        "episodes_dir": str(ep_dir),
        "scalar_modes": scalar_modes,
        "verifier_latency_ms": latency_summary,
        "episodes": episodes_report,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    # Print concise Markdown comparison table
    print(f"# LoopGain v{LOOPGAIN_VERSION} Offline Feature-Gate Replay\n")
    print(
        f"Verifier latency ({latency_summary['samples']} packets): "
        f"min={latency_summary['min_ms']:.0f}ms, median={latency_summary['median_ms']:.0f}ms, "
        f"p95={latency_summary['p95_ms']:.0f}ms, max={latency_summary['max_ms']:.0f}ms\n"
    )
    print("| Episode | `raw_sum` | `deduped_root_sum` | `tiered_weighted` |")
    print("|---|---|---|---|")
    for ep_id, modes in episodes_report.items():
        cells = []
        for mode in scalar_modes:
            r = modes[mode]
            h = r["halted_at"] or r["final_decision"]
            if not h:
                cells.append("n/a")
                continue
            rb = (
                f" → rb iter {h['rollback_target']['iteration']}"
                if h.get("rollback_target")
                else ""
            )
            cells.append(f"{h['state']} @ iter {h['iteration']} ({h['action']}{rb})")
        print(f"| `{ep_id}` | {cells[0]} | {cells[1]} | {cells[2]} |")


if __name__ == "__main__":
    main()
