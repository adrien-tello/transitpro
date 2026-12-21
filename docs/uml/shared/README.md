# Whole-system UML diagrams

## Unified class diagram (whole group)

| File | For |
|---|---|
| [unified-class-diagram.png](unified-class-diagram.png) | **The requirements document.** All 21 classes and links, key attributes, large text |
| [unified-class-diagram-enumerations.png](unified-class-diagram-enumerations.png) | Companion page: every enumeration (Role, ParcelStatus...) |
| [unified-class-diagram-full.png](unified-class-diagram-full.png) | Annex / screen: every attribute and operation |

SVG versions are next to each PNG (sharp at any zoom).

The 21 classes of the central database, grouped in one package per module, with the owner of each module.
It goes in the requirements document (FRD), section "Data model".

How to read it:
- **«tenant»** classes belong to exactly one Agency (`agencyId`); those 11 links to Agency are not drawn.
- An attribute typed with a class (`actor: Employee`, `origin: Branch`) is an association shown as an attribute.
- The box on the right lists the rules that connect the modules (Fleet → Booking, HR → Booking, ... → Finance).
- Each member's own module diagram shows every field of their classes.

Source of truth: `server/prisma/schema.prisma`. If the schema changes, the diagram is redrawn.

## Component, deployment and state machine diagrams

| File | What it shows |
|---|---|
| [component-diagram.png](component-diagram.png) | The software parts: mobile app, web dashboard, web gateway, the API with its request pipeline, 11 business modules and shared libraries, the database and the 4 external services. The interfaces the API offers (REST, SSE events, OpenAPI) and which module uses which |
| [deployment-diagram.png](deployment-diagram.png) | Where each part runs in production: phones and browsers, Render (static site + Docker web service, Frankfurt), Neon (managed PostgreSQL), external services, and GitHub Actions deploying through Render deploy hooks. Also the same system on a laptop or CI runner with Docker Compose |
| [state-machine-ticket.png](state-machine-ticket.png) | The life of a ticket: RESERVED, PAID, BOARDED, CANCELLED, with the guards and actions in the code (seat held, cash refund, refund pending, boarding window). Below it, the trip states that decide when a ticket can board |

Source of truth: `server/src/modules`, `render.yaml`, `docker-compose.yml`, `.github/workflows/ci.yml`. If they change, the diagrams are redrawn.
