Uplift `$system` from **$source_version** to **$target_version**: same stack, newer version.
The code is `legacy/$system`, often a symlink to where it really lives: say where it points (`readlink legacy/$system`) in one line before you start. If `legacy/$system` does not exist, stop and say so: nothing can run without the code, so the fix is `/code-modernization:modernize $system --source <path to the code>`. Run every subagent in the foreground and wait for its result: never end your turn while one is still running. Stop any server or other process you started (a legacy app on a local port, a watcher) before you finish, and say you did.

This is **not** `transform`, which extracts intent and rewrites idiomatically. Here the code is good
and only needs to run on a newer runtime. **Preserve structure and make the smallest diffs that compile
and behave identically on the target**, driven by the *known* breaking changes between the two
versions, not by re-deriving business logic. The optional fourth argument `$project_pattern` scopes the
work to matching projects.

**The strong case is a real dual run.** If both runtimes execute here, one test suite runs on both and
the equivalence proof is a differential test. It is not always available: .NET can multi-target one
test project (`net48` and the target) but `net48` runs only on Windows or Mono; for Java it is the whole build
run under two JDK toolchains; Python 2 cannot import an un-rewritten module under Python 3. When both
cannot run here, equivalence falls back, as in `transform`, to characterization tests pinned to
recorded outputs on the target only. That is fine, but label it honestly (Step 0.3, Step 7).

## Step 0 — Toolchain and version pinning (fail fast)

1. **Pin the version pair exactly.** If the versions were not given, take them from `analysis/$system/INTENT.md` or the
   brief. If either version is missing or vague (".NET" with no number), stop and ask. **Check that the target is
   supported** as `${CLAUDE_PLUGIN_ROOT}/references/target-versions.md` says: looked up, never remembered, and the
   versions you offer when you ask are looked up too. When the move spans several major versions or two things at once
   (a JDK and a framework: Java 8 with Spring 4 to a newer JDK with Spring Boot), split it into hops that each build and
   pass their tests before the next starts (for example Java 8, 11, 17, then the target), name the order in the plan,
   and treat each hop as its own pilot.
2. **Target runtime, required.** Verify it builds and tests (`dotnet --version` and a `dotnet test`
   smoke; `mvn` or `gradle`; `python3 -V` and `pytest`).
3. **Source runtime, the baseline oracle.** Verify the *old* version also runs here. If it does not
   (common in CI and sandboxes: no .NET Framework on Linux), say so: dual run degrades to target-only
   and equivalence falls back to recorded outputs. Note it in the plan and in UPLIFT_NOTES.
4. **Can the existing test suite run on $target_version as-is?** This reshapes the plan. A test
   framework whose runner does not support the target (NUnit 2 or MSTest v1 on modern .NET, JUnit 4
   without the vintage engine, `nose` on Python 3) makes the test migration a **prerequisite, not a
   leaf**: nothing migrated can be validated until the tests that validate it run. Read the framework
   and version from the test manifests and check them against the target. If the answer is no, it is an
   explicit *early* phase in Step 2 and in the brief.
5. **Detect the ecosystem migration tool**, and distinguish **present**, **runnable here** and
   **actually ran**: most need a working restore and build (often network), so installed is not the
   same as produced findings. Never fold a tool's findings into the catalog unless it ran; say
   "coverage lost: <tool> needs restore and network, unavailable here" instead. .NET:
   `dotnet upgrade-assistant` (also applies changes in place; `apiport` analyzes compiled assemblies
   and is archived, so optional). Java and Spring: OpenRewrite (`mvn rewrite:dryRun` is headless and
   emits a patch: the most reliable). Python: `pyupgrade` (`2to3` is removed in 3.13, `python-modernize`
   is abandoned). JS and Angular: `ng update` (edits in place, needs a clean git tree and
   `node_modules`).
6. **Where the tests point.** Before running any suite, read its configuration for the databases, queues and services it
   connects to. If any is not a local or throwaway instance, stop and ask which environment to use: the baseline and
   the proof both run the old code against it.

`/code-modernization:modernize-preflight $system $target_version` gives the full readiness report.

## Step 1 — Working copy, project graph and order

**The brief is binding.** If `analysis/$system/MODERNIZATION_BRIEF.md` exists, this invocation executes
one of its phases: find the phase whose `Command:` is this one and whose scope matches
`$system` or `$project_pattern`, and treat its scope, entry criteria, exit criteria and the user's edits
as binding on the plan in Step 2. An unmet entry criterion ("baseline recorded", "pilot playbook
approved") is the next step: meet it, never re-plan around it. If no phase matches, stop and ask.

**Working copy first.** An uplift edits a whole solution *in place* (target frameworks, API fixes,
the `.sln` and relative project references intact, a reviewable `git diff`). So copy it once, whole:
`rsync -a --exclude .git legacy/$system/ modernized/$system-uplifted/` (the recommended deny rule refuses a `cp` out of the
source directory), and do all editing there, git-tracked in its own new local history (`git init` and a first
commit in the copy only, never in the source repository). `legacy/$system` stays the untouched baseline. Do not
commit files that look like credentials or production configuration (keystores, `*.pem`, `.env*`, `*prod*`
settings): leave them out of the first commit, list them in `UPLIFT_NOTES.md` and let a person decide.
Copying the whole solution keeps the relative references intact and makes the result a real diff
against the seeded copy. For a very large git-tracked source, the plan may propose
`git worktree add --detach modernized/$system-uplifted` in the source repository instead of a copy
(no bytes copied, but it records the worktree in that repository's `.git`, to be removed with
`git worktree remove` when done): let the user choose at the Step 2 gate.

**Graph and order.** Reuse `analysis/$system/topology.json` if it exists, else build a quick
project graph (`.csproj` and `.sln` references, Maven modules, package imports); a cycle needs a manual
cut. Default order is **leaf-first**, with these overrides, called out in the plan:

- **Spanning nodes go first.** The dual-run test project and shared test utilities reference the
  whole graph; stand them up or multi-target them before migrating anything.
- **A dependency delta every consumer shares forces a coordinated cut** (EF6 to EF Core, `javax` to
  `jakarta`): its own cross-cutting step, not leaf-first.
- **Multi-target shared libraries during the transition** (`net48` plus the target in
  `<TargetFrameworks>` on shared leaf libraries) so old and new consumers can both reference them.
- **A shared node with consumers outside this scope needs a recorded decision before an in-place
  edit.** `PREFLIGHT.md` Check 6 lists them; the brief's §3 owns the decision (keep it buildable for
  both old and new consumers, widen the scope, or schedule the break). Without one, getting it from the
  user is that node's entry criterion: stop and ask.

## Step 2 — Plan (human gate)

Present, and **change nothing until the user approves** (plan mode if available): the exact version
pair, with the **Target versions** table (kept at the top of `DELTA_CATALOG.md` unless the brief has it; anything
not `supported` and not yet decided is a question here); the working-copy plan; which ecosystem tool you will drive
and whether it can run here; the project order with the overrides above; the harness plan and **whether a true dual
run is possible or it is target-only** (.NET: one test project multi-targeted, the `net48` leg needs Windows; Java: a
double JDK build; Python: separate interpreter environments); how equivalence is proven (**the baseline
on $source_version is the oracle and $target_version must reproduce it**, or characterization tests
against recorded outputs); anything ambiguous.

## Step 3 — Delta catalog (the driver artifact)

Build `analysis/$system/DELTA_CATALOG.md`: the breaking and behavioral changes between the two
versions **that this code actually hits**. **Reuse it** if it exists and is newer than the source (the
brief may have just built it); regenerate only if missing or stale.

**Preferred, with the Workflow tool** (this invocation authorizes it):

Call it by name (the plugin registers it); if the tool does not know the name, pass `scriptPath: "${CLAUDE_PLUGIN_ROOT}/workflows/uplift-deltas.js"` instead:

```
Workflow({
  name: "code-modernization:modernize-uplift-deltas",
  args: { system: "$system",
          source: "$source_version", target: "$target_version", projectPattern: "$project_pattern" }
})
```

It runs one finder per delta category (API removed, behavioral-silent, project system, dependency; the
finders also probe reflection and encapsulation, globalization and locale, hosting and runtime config,
the highest-blast-radius classes) in parallel, folds in the migration tool's report only if it ran,
verifies each delta against the cited code, and returns delta cards. Tell the user the finder count
first. The finders are read-only: **you** write `DELTA_CATALOG.md`. Surface `injectionFlags`, and read
`upliftVsRewriteSignal` (see the end of this file).

**Fallback:** spawn the **version-delta-analyst** agent: "Build the delta catalog for uplifting legacy/$system
from $source_version to $target_version. Run the ecosystem migration tool in report mode, intersect its
findings and the known breaking changes with what this code uses, cover all four categories, cite
file:line, flag silent-behavioral deltas as test-before-touch, never under-report dependency deltas."

Either way rank by blast radius and mark each delta **Mechanical** (a codemod can do it) or **Judgment**
(a human decides). Check any dependency version a fix names in the package registry before you write it down.

## Step 4 — Dual-target harness (before touching code)

1. **Prove the harness shape on a real type, not a dummy.** A dummy test proves only that the framework
   multi-targets; the hard part is one test binding to **two builds of the system under test**. Pick one
   trivial real type and assert on it under both targets; if that will not go green on both, fix the
   harness now, not mid-migration. If the source leg cannot run here (Step 0.3), prove the target leg and
   mark it target-only.
2. **Baseline is the oracle, and it goes in a file.** Run the existing suite on **a scratch copy of `legacy/$system`** (the $source_version code; a build writes output, and nothing is ever built inside the source) and
   write the per-test table to **`analysis/$system/BASELINE.md`**, including the tests legacy fails: you
   are proving *no behavior changed*, not *all tests pass*. **Measure it, do not type it:** keep the runner's
   own result files or raw log of that run (Maven `target/surefire-reports`, `pytest --junitxml`, a `dotnet test`
   log) under `analysis/$system/baseline/` and name them in a `Recorded:` line of `BASELINE.md`; the proof step
   counts a baseline it can read from those files, and a typed table alone caps the verdict at PARTLY PROVEN.
   If the source runtime cannot run here, write th
