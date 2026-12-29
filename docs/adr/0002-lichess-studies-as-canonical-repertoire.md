# Use Lichess Studies as the canonical Repertoire source

The **Player** already plays and studies on Lichess mobile, where Lichess Studies support variations, comments, arrows, and mobile viewing for free. We decided to treat Lichess Studies (with raw PGN import as a secondary fallback) as the canonical **Repertoire** source of truth.

## Considered Options

- Custom in-app repertoire tree editor — rejected for v1 because it duplicates Lichess's free mobile/desktop editor and slows time-to-value.
- Local-only PGN files in git — rejected as primary source because editing PGNs on a phone is painful.

## Consequences

- **Repertoire** syncing must respect Lichess's 64-chapter-per-study limit (group openings across multiple studies as needed) and use a personal access token for private/unlisted studies.
- Because the system owns only derived **Evidence Packets** and coaching history—not the **Player**'s manual notes—resyncing a Study never overwrites user-authored theory.
