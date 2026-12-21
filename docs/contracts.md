# Pinni executable contracts

## Boundaries

Core is TypeScript/Node domain logic with no terminal, host-agent tools, network,
Git subprocesses or CLI argument parsing. CLI imports its public package root.
Only the Git wrapper launches a product subprocess. Tests may use isolated Git
remotes and child Node processes. No public npm publishing is configured.

Generic init produces six shared files: AGENTS.md, the root .gitignore,
.pinni/config.yaml, .pinni/project.md, .pinni/.gitignore and .pinni/.pinni-templates.json.
Local transactions are excluded. The root ignore block can be disabled with
--no-root-gitignore; existing explicit ignores are not duplicated. The internal
/.local/ rule is always maintained. Status probes Git rather than inferring the
effective result from file contents. Platform guidance points to AGENTS.md.
Hooks are opt-in and read-only. CLI JSON uses `schemaVersion: 1` and errors
carry `error.code` and `error.message`. Hook payloads keep the host's envelope.
Use `--text` for Chinese terminal output. Each occurrence of `--check`,
`--unverified`, `--blocker`, `--tried`, `--next`, `--changed`, `--files` or `--spec`
consumes one value. Repeat the flag to supply more, e.g.
`pinni context --spec .pinni/spec/a.md --spec .pinni/spec/b.md login`.

## Task and document versions

- Task statuses: draft, doing, blocked, done, cancelled. They do not imply tests.
- `task new` accepts inline Markdown with `--brief` or a file with `--prd`, never
  both. Without `--start`, it returns the full draft with a top-level revision.
  With `--start`, require nonblank PRD text and return a doing task containing
  only meta, revision, format and directory, plus the usual session, sessionSource,
  autoResolved and view at the top level. Use `task.revision` for the next write.
  Both formats accept `--plan` and otherwise use the default S1 plan. Inline
  briefs and shortcut PRDs cannot be blank.
- Quick: YAML frontmatter plus PRD and Plan separated by `<!-- pinni:plan -->`.
  Accept `<!-- tll:plan -->` when reading and emit the new separator on edits.
  Before locking, Core checks the supplied or title-generated PRD against the
  same boundary the parser sees, including the newline before the real separator.
  A conflicting LF/CRLF line, even at the end, fails with `INVALID_DATA`; create
  with `--standard` instead. Inline mentions and a marker at byte zero round-trip.
  Updates check revision first, then the replacement PRD. On conflict, run
  `task expand` and use its returned revision for `task update --prd`. No failed
  boundary check writes task documents, bindings, events or a transaction.
- Standard: task.json, prd.md and plan.md in the same stable directory.
- Unknown metadata survives writes. Identity/creator/creation time are immutable.
- Explicit expand only. Reject competing formats and existing expansion targets.
- Document revision is SHA-256 over sorted relative paths and LF-normalized text.
- Update/expand/checkpoint require an expected revision. A stale writer fails.
- User Markdown is not parsed into a second plan schema; step IDs are preserved.
- One Task represents one independently deliverable outcome. Default PRD scaffolds
  ask for goal, in/out scope, observable acceptance and linked references. Reuse
  requires the same scope/acceptance, not merely the same project/module/session.
  New deliverables use new IDs; implementation/testing fixes for the same acceptance
  remain Plan steps. This semantic boundary is agent guidance, not a schema validator.
  Existing documents and supplied PRD/Plan text are never rewritten to fit a scaffold.

### PRD-referenced knowledge

Declare one dependency per line: `规则：.pinni/spec/车辆项目/历史 数据口径.md`.
Both colons (`:` and `：`) and Markdown bullet or numbered list prefixes work.
The rest of the line is the path, including internal spaces. Only regular
Markdown files under `.pinni/spec/` are eligible. Ignore fenced examples,
ordinary mentions and the trailing reports described below, including in full
view. All tasks use this same grammar. The task revision covers the declaration,
not the spec body.

`task new` (draft and `--start`), `task update`, context and read-only hooks
use the same parser. Missing, escaping or linked declarations produce warnings
without blocking saves or reading unsafe targets. A clean write receipt has no
`warnings` field. Former Next-style path mentions trigger one migration hint:
declare the rule or use `context --spec` (temporary only for archived tasks).
Read legacy Fusion `meta.specs` arrays after declarations. Preserve the original
field and unrelated metadata. There is no task-level `--spec` or `--clear-specs`
option, new parser version or automatic rewrite.

### Cancel and archive

`task cancel <id> --expect <rev> [--reason]` moves draft/doing/blocked to
`cancelled` (optionally storing `cancelReason`) without a bound session;
done/cancelled fail with `INVALID_STATUS`. `task archive <id>` moves a done or
cancelled task directory byte-for-byte to `.pinni/tasks/archive/<id>` without
rewriting traces, refusing symlinks and existing targets. `task list` excludes
archives unless `--archive` is passed. `task show`, all context views and trace
reads resolve the original ID in the active or archived directory. A collision
is a `CONFLICT`. Current document revisions use the resolved paths. Event
references point into the actual trace directory; original revisions, snapshots,
attachments and evidence remain unchanged. Mutations, binding, start and event
retries on an archive fail with `TASK_ARCHIVED`. A session still bound to an
archived task is checked against the archived copy before rebinding.

## Trace

One JSONL file per locally generated session UUID. Sequence is local to that
file, not project-wide. A checkpoint records event UUID, stable retry key, UTC
time, human actor separately from platform/agent, document revision and full
document snapshots. Same-key different requests fail. Snapshot history begins
at an explicit checkpoint; this is not a transcript or keystroke recorder.

CLI checkpoints collect the existing Git HEAD, not a future/self-referencing
commit hash. User evidence remains reported evidence. Checkpoint never runs or
invents verification. Native-goal events do not close tasks. Finish does so
explicitly and writes its state and event together.

On checkpoint, handoff and task finish, repeated `--tried` values populate
`evidence.tried` with conditions, observed results and the scope of the attempt.
The existing `evidence.next` remains advisory: handoff Markdown and text output
label it “前任建议下一步（非硬约束）”. Neither field imposes a project rule.

## Storage and concurrency

Files are UTF-8. Cross-device paths use POSIX separators; absolute/escaping paths,
Git internals and symlink components are refused. State uses same-directory
temporary files, fsync, then rename. A project-local exclusive lock serializes
cooperating writers. No time-based stealing of a possibly live lock.

A transaction persists exact before/after text before applying changes. Recovery
can resume or roll back only while every file matches one of those states; later
edits cause a conflict instead of data loss. A failed write names the transaction.
Readers can encounter an incomplete multi-file transaction and must recover it;
atomic file replacement does not make arbitrary external editors transactional.

Local state is ignored by Git and is operational state, not an authentication
boundary against another process with the same filesystem privileges. Start without
an explicit session, PINNI_SESSION or an existing native mapping creates a new
UUID and binds it in the same transaction as the status update. Checkpoint,
handoff and finish may infer only one local binding matching this task. Zero
or multiple matches fail with SESSION_REQUIRED or SESSION_AMBIGUOUS.
An explicit binding to another task fails with SESSION_MISMATCH. A requested
native window without a mapping must start first and cannot borrow another
window's binding. Empty session arguments are invalid; omit the option to use
the normal selection order. Task start and recording commands return `sessionSource`:
`new`, `explicit` (--session or PINNI_SESSION), `native`, or `task-bound`.
Only `task-bound` sets `autoResolved: true`. Start checks the revision and view
before writing a session or native mapping. An explicit start `--view` is saved
on the binding; the environment override is temporary.

`task new --start` uses the same lock and a single transaction for new task
documents, session and any new native mapping. Reuse an unbound session or a
binding to a readable, complete done/cancelled task only. For draft, doing or
blocked, return `SESSION_BUSY` with `error.taskId`; a missing or broken task
also stops creation. Use separate `task new` and `task start` for a deliberate
switch, plan review, explicit view or file attribution. The shortcut neither
changes Git policy nor attributes code. It projects session identity as on
start, without returning documents or history in any view.

`session list` and `status` return valid sessions by decreasing updatedAt,
using file mtime for old records without it. Diagnostic reads report corrupt
records in `warnings`. Session inference and commit attribution use strict
reads: skipping a broken binding could make an ambiguous identity appear unique.
Status reports initialized, platforms, hooks, hasSpecIndex, localIgnored,
templateUpdatesNeeded (count of planned changes, null if not available), active
tasks, user, policy, locks and pending transaction IDs without attempting repairs.

## Context and native tools

Small local fixes, read-only work and standalone documentation of knowledge do
not require a task. New deliverables and cross-session work do. The embedded
collaboration guide covers host delegation. Shared records travel through
authorized Git operations; .pinni/.local stays on this device.

Selection: explicit ID, then local session binding, otherwise active candidates only
(draft/doing/blocked). Closed tasks remain accessible by explicit ID or task list.
Read paths never create local state. Default budget is 16 KiB of compact JSON;
the shared YAML contextBudget or explicit --budget can change it. Under pressure,
reserve all references, then pack complete content by priority: PRD (or the
Quick document), other visible task files, project, PRD declarations, historical
bindings, temporary `context --spec` paths, optional `spec/index.md`, trace
summaries, then an explicitly requested live Git summary. Skip oversized content
without evicting later small items. Each omitted document or event
retains its path, revision and `omitted` hint. Acceptance criteria are never
partially truncated. If references alone exceed the budget, the command
returns `CONTEXT_BUDGET` rather than raising the limit. JSON escaping and UTF-8
bytes count toward the budget; it is not a token count or a limit on the hook preamble.

All views and mapped read-only hooks use the current workspace contents and
LF-normalized document revisions. Skip missing or unsafe PRD references with
warnings. Keep the first occurrence of a normalized path, including an
explicitly requested index. An absent implicit index is silent; an index above
1200 bytes warns. Neither context nor hooks walk the spec directory or count
unrelated documents. Use `recall` for discovery. No search results, task
attachments or other task bodies are injected.

Context warns when combined PRD/Plan text exceeds 8 KiB, independent of output
budget. This is advisory, not a size rejection or proof of multiple deliverables.
Keep briefs concise; link designs/logs and related IDs without copying history.
No automatic split, attachment move or historical trace rewrite is performed.

Views use the same precedence for context, task start and hooks: explicit view,
PINNI_CONTEXT_VIEW, session view, execute. Task start returns the selected task
and binding, not historical events. Context and hooks use the following projections:

- **execute**: metadata, PRD and Plan. Per session, select the latest non-handoff
  event, latest non-handoff evidence other than a tried-only record, latest
  handoff and latest event containing a nonblank attempt (including handoffs).
  Deduplicate by event. Include narratives, human name, reportedChecks, files,
  blockers, unverified, tried and next where available. Omit platform and agent.
- **verify**: metadata and PRD, without Plan or raw Quick files. Exclude handoffs
  before selecting status and evidence, including when a handoff was the only
  event. Trace hints are limited to revision, collected.baseCommit, reportedOnly,
  files, blockers and unverified. Omit narratives, actors, tried, next,
  reportedChecks and raw evidence. Per session, keep the latest non-handoff
  status and the latest non-handoff event with nonempty normalized files,
  blockers or unverified. Deduplicate by event. Checks, attempts, advice, notes
  and empty lists alone cannot displace a hint. If no hints exist, keep the
  original latest evidence reference. Never merge events or carry historical
  blockers forward as current facts.
- **full**: include every event's reference, actor, original collected fields,
  rawEvidence and normalized evidence with a field index. Prefer recent evidence
  when space is tight. Read snapshots and omitted events at the referenced
  `trace/<session>.jsonl#<seq>`. Sequence is local to that session.

Only the CLI, with a selected task, resolved `verify` view and explicit `--base`,
queries Git. `--no-git-diff` wins. Trace commits are historical evidence, not
inferred comparison bases. `gitDiff` compares the specified commit to the worktree,
excluding `.pinni/`, with tracked numstat (binary counts are null), renames and
untracked paths. Cap the combined lists at 50 files. Fit whole entries in the
remaining compact JSON budget, tracked first, and set `truncated` when shortened.
Warn instead of reporting no changes when Git fails or the summary cannot fit.
Required warnings share the same byte limit; if references and warnings alone
do not fit, return `CONTEXT_BUDGET`. Core and hooks never invoke Git.

Keep reports out of the PRD. In Quick and Standard documents, verify recognizes
consecutive trailing report lists under `## 完成情况` or `## 当前状态`, or a
standalone `当前检查：` line after a blank line, only after an explicit acceptance
marker (`## 验收`, `## 验收标准` or `验收：`). Fenced examples and ordinary requirements
remain intact. This is a read projection; the original revision, document,
and old traces do not change. Views guide independent review, not access control.

### Knowledge search and references

Recall searches only .pinni/project.md, Markdown specs, root README*.md
and Markdown/MDX in docs/ or doc/. No index files are persisted. Match English
terms case-insensitively at ASCII letter/digit boundaries. `CLI` matches
`@pinni/cli` and `CLI_OPTIONS` but not `client`. Weight whole identifiers and
paths above components split at `_`, `-`, `.` or `/`. Keep CJK runs and bigrams,
phrase and heading bonuses, and at most two sections per document. Fenced
headings and supersession examples are ordinary content.

Both commands return `schemaVersion: 1`, `results` and `warnings`. Recall sets
`incomplete` when warnings are present. Count only body scan attempts in
`scanned` (at most 300); skip and warn on unreadable, non-UTF-8, oversized or
symlinked documents. All loads enforce the path whitelist, symlink checks and
256 KiB file limit. Unsafe direct reads fail.

In the first 30 lines, `status: superseded` or `superseded_by: docs/contracts.md`
marks a lower-ranked source. An invalid link warns without discarding the
source. Both commands follow links for returned items only, across scopes and
beyond the scan cap. Reuse known metadata within the command; for other targets
read in chunks through line 30 only. These lookups never add candidates or
consume excerpt budget. Return `superseded_by` only for a reachable current
document within three hops. Warn on missing or unsafe targets, cycles and longer
chains. Never replace the cited text with successor text.

Default excerpt budgets are 3000 Unicode code points for recall and 4000 for
read, shared across results. References use
`path:start-end#xxxxxxxx` with POSIX paths, inclusive 1-based lines and the
first eight hex digits of the LF-normalized range hash (join lines with LF).
Long sections reference a window around the match. For an oversized line,
`path:start-end@N#xxxxxxxx` also gives a zero-based Unicode code-point offset
into the range. Readers also accept historical whole-document revisions.
If the file is gone, return only `ref`, `stale: true` and `reason: "missing"`.
For existing superseded sources, include `superseded: true` and the resolved
`superseded_by` when available, even for stale ranges (`out_of_range` or
`modified`). Stale items never include content. Rerun recall to obtain a new ref.

```json
{
  "schemaVersion": 1,
  "results": [{
    "ref": "docs/old.md:10-20#12345678",
    "stale": true,
    "reason": "modified",
    "superseded": true,
    "superseded_by": "docs/contracts.md"
  }],
  "warnings": []
}
```

### Native plan mode

Native plan mode is authoritative. Shared guidance and --read-only/PINNI_READ_ONLY
prevent CLI persistence when supplied. Hooks never write regardless of mode.
The main agent imports confirmed Plan text when writes resume. Native goals are
invoked by the main agent only with explicit intent and host capability, never
by a subprocess pretending to execute a slash command.

## Git

Shared settings never grant permission. Policy is keyed by local Git identity,
with records/task scope and session/task/repo-user duration. Grant requires an explicit local session and human consent. Inferred bindings cannot exercise a session grant or resolve concurrent commit identities. An agent must not self-authorize.

Only checkpoint/handoff/finish may attempt a commit. Existing staged changes,
merge conflicts, stale task snapshots or ambiguous code attribution cause a
skip while keeping records. Code files require the same task, unchanged base HEAD, explicit start-time attribution
and explicit checkpoint-time selection. Initially dirty files are ineligible.
This cannot determine who edited the same file after start; shared editing
requires manual commit. `--changed` records evidence only; it never selects files
for a commit. No git add ., force-add, auto-push or arbitrary shell.

Normal Git hooks run. A failed commit leaves a local retry receipt plus its
staged files. Retry is allowed only when the index and file bytes match that
receipt; unrelated staged work still prevents commit.

## Migration and updates

The source CLI, installed packages and single-file CLI share one migration
engine. They ship no maintenance entry scripts, legacy Python runtime or
project data. Core owns conversion, paths, locks and transactions; CLI owns
detection, managed templates, proposal input and presentation. No model call
or agent subprocess is involved. See [migration examples](migration.md).

Before registration or locking, init and update check for competing directories,
links, legacy instructions, locks and pending transactions. An existing
`.pinni/config.yaml` with a different product fails with `INVALID_CONFIG`.
Ordinary init retains its success receipt. A single `.trellis` or `.tll`
directory or active legacy instructions yield a read-only init review. Update
refuses this state. A bare init review exits 2; explicit preview (`--dry-run`
or `--proposal`) exits 0. Both return `status: "INIT_REVIEW_REQUIRED"`,
`applied: false`, evidence, moves, before/after changes, blockers, canApply,
agentInstructions and revision. Errors exit 1. Preview never acquires a lock.

An optional file or stdin proposal contains only baseRevision, agents (entire
custom body), optional project and specs (full Markdown by relative path under
`.pinni/spec/`), decisions and optional questions. Pinni owns the managed block.
Require a proposal for edited or unverified legacy AGENTS blocks and unmarked
workflow directives. The current agent and user judge semantic preservation
against the actual before/after files. Malformed, nested or repeated markers,
unverified CLAUDE blocks, custom Cursor conflicts, mixed hooks, conflicting
plans, duplicate targets and invalid parents block migration. Only verified
runtime files are removed. Separate `tll hook` and `trellis-lite hook` commands
can be detached without removing unrelated hooks.

Stop old writers before applying. Init requires `--apply --expect <revision>`.
The revision binds the root, source inventory and contents, relevant external
files, registration and template options, proposal and final changes. Replan
under the source lock; mismatches require a new preview. The source-only
compatibility scripts retain explicit one-shot `--apply` with a locked recheck
and no implicit registration. Preserve unknown metadata, original Trace bytes
and snapshot paths, PRDs, plans and attachments. Current document revisions
change with their paths. Preserve custom config under history and turn off
automatic commits. Old transaction and policy directories move to isolated
local backups. Back up affected rules and knowledge before rewriting them.

The directory journal (`.local/pinni-migration.json`) lists moves and the
content transaction ID. Stage the pending transaction before renaming the
source to `.pinni`. After rename, `recover` can resume or roll back content
only, without implicitly modifying ignore rules or reversing directory moves.
If interrupted before rename or rolled back after rename, reconcile the
directory journal manually before retrying. Never overwrite subsequent edits.

Template updates protect edited blocks and retain external rules. Explicit
`--root-gitignore` or `--no-root-gitignore` takes precedence over the manifest's
`rootGitignore` boolean, then the default (true). The chosen value persists on
apply only. Opting out leaves the root file untouched. Custom rules in
`.pinni/.gitignore` are not rehashed as a template; only a missing local ignore
rule is appended.

The shared entry is limited to 1800 UTF-8 bytes. New project notes prompt for
background, verification commands and global constraints. Existing user edits
are preserved. No spec directory, sample, index or mandatory knowledge review
is created by initialization or update.

## Local user registration

CLI init accepts -u/--user. First initialization falls back to Git user.name;
subsequent init preserves the registered name unless -u is explicit. A missing
or blank name fails before initialization with an actionable error. update does
not register or change a user. Global --actor is a temporary task/session override,
not an alternative registration option for init.

The UTF-8 .pinni/.local/user.json stores schemaVersion: 1 and name. Core validates
and serializes it; CLI resolves Git fallback. Registration joins the same locked,
recoverable transaction as template changes, outside the shared template manifest.
Dry-run/native read-only modes cannot persist it. Names do not grant permissions,
change Git config, create sessions or rewrite existing actor/trace history.

Actor precedence for new tasks/sessions: explicit --actor, selected session,
registered project-local name, Git user.name. Invalid stored names fail closed;
an explicit init -u can repair registration. Existing sessions retain their actor.
