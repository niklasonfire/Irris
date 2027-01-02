## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues at niklasonfire/Irris.
See `docs/agents/issue-tracker.md`.

When implementing tickets, delegate each ticket to a subagent using the
`implement` skill. Give it the applicable approved UI references and
dependencies. Integrate and check the combined result, including shared
interactions across screens. Delegation does not replace visual approval.

### Triage labels

Use the five standard Matt Pocock triage labels.
See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repository with a shared glossary and ADRs.
See `docs/agents/domain.md`.

### Visual approval for UI changes

The user approved the [combined design for #55](docs/adr/0010-approved-photo-and-transfer-views.md).
It is binding for everyone working on the twelve scenes, across all tickets
and entry points. Open the linked offline reference before starting. Include
the applicable scenes and the reference in each affected ticket and agent
brief. The per-scene choices take precedence over earlier alternatives.
Reuse this approval while the design stays the same.

Before implementing a substantial UI change, get explicit visual approval
from the user. This includes new screens, changes to navigation or primary
actions, and significant changes to layout, hierarchy or interaction.
Small fixes that preserve the approved design can proceed directly.

- Use the `prototype` skill to show the affected flow in context. A throwaway
  prototype with sample data and simulated actions is enough. No full app
  or APK build is required for this review.
- For mobile UI, provide a self-contained HTML file that works offline on a
  phone without access to the development machine. Test the exported file
  at phone width, including navigation and any variant switches. Include
  a screenshot of each option for viewers that block scripts.
- Ask the user to approve a design or request changes. Wait for explicit
  approval before implementing the affected UI. If the design changes
  substantially, show the revised prototype for approval again.
- Record the approved design and its visual reference in the issue or an
  ADR. Reuse that decision across related tickets while the design stays
  the same, as in [ADR 0001](docs/adr/0001-immich-photo-actions.md).
  Keep prototype code out of production and compare the finished UI with
  the approved reference.
