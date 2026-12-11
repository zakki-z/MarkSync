# MarkSync documentation

## Using and building it

- [Features](features.md): what each part does, its rules and endpoints, and a walkthrough to try it.
- [Development](development.md): running the stack, configuration, data, tests and CI.
- [Deployment](deployment.md): AWS, going live, releasing and rolling back.
- [Frontend styling](frontend-styling.md) and [frontend performance rules](frontend-performance.md).
- Services: [Auth](../backend/auth-service/README.md), [Collaboration](../backend/collaboration-service/README.md).

## Design decisions

| ADR | Decision |
| --- | --- |
| [ADR-001](adr/ADR-001-real-time-concurrency-architecture.md) | Real-time concurrency architecture |
| [ADR-002](adr/ADR-002-application-stack-and-document-storage.md) | Application stack and document storage |
| [ADR-003](adr/ADR-003-workspace-document-authorization.md) | Workspace document authorization across services |
| [ADR-004](adr/ADR-004-invitations-and-membership.md) | Invitations and membership |
| [ADR-005](adr/ADR-005-workspace-presence.md) | Workspace presence and messaging |
| [ADR-006](adr/ADR-006-collaborative-synchronization.md) | Collaborative synchronization with Yjs |

## Coursework evidence

- **Formal verification (Task 3):** the TLA+ model and how to run it ([formal/README.md](../formal/README.md)),
  the [report](../formal/report/report.md), the [proposed fix](../formal/proposed-fix.md) for the bug TLC
  found, the TLC logs in `formal/logs/`, and the [AI prompt log](../formal/ai-prompt-log.md).
- **Performance:** the [frontend performance baseline](perf/ui-performance-baseline.md).
- **UI redesign:** before and after screenshots in `design/` (light and dark, desktop and mobile).
