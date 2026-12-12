// GET /api/catalog — sin token: solo versiones reproducibles para el criterio activo.
// Con x-tutor-token válido: todas las versiones con estado, marcas, opiniones, criterios y candidatos.
// Nunca expone privateFile.
import { NextResponse } from "next/server";
import { criteria, titles } from "../../../catalog/fixtures.ts";
import { loadCandidates } from "../../../catalog/candidates.ts";
import { getSession, tutorToken } from "../../../server/session.ts";
import { loadState } from "../../../server/state-cookie.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

export async function GET(req: Request) {
  loadState(req);
  const s = getSession();
  const titleOf = (id: string) => titles.find((t) => t.id === id)!;

  if (!s.isTutor(tutorToken(req))) {
    const items = s
      .currentVersions()
      .filter((v) => s.playable(v.id))
      .map((v) => {
        const t = titleOf(v.titleId);
        return {
          versionId: v.id,
          titleId: t.id,
          title: t.name,
          topics: t.topics,
          blurb: t.blurb,
          edition: v.edition,
          durationSec: v.durationSec,
        };
      });
    return NextResponse.json({ tutor: false, activeCriterionId: s.activeCriterionId, items }, { headers: noStore });
  }

  const versions = s.currentVersions().map(({ privateFile: _omit, ...v }) => ({
    ...v,
    title: titleOf(v.titleId).name,
    status: s.status(v.id)!,
    statusByCriterion: Object.fromEntries(criteria.map((c) => [c.id, s.status(v.id, c.id)!])),
    decision: s.decisionFor(v.id) ?? null,
    playable: s.playable(v.id),
  }));
  return NextResponse.json(
    {
      tutor: true,
      activeCriterionId: s.activeCriterionId,
      criteria,
      titles,
      versions,
      decisions: s.allDecisions(),
      candidates: loadCandidates(),
    },
    { headers: noStore },
  );
}
