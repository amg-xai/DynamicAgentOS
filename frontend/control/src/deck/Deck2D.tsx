// The animated 2D deck: shown in 2D mode, without WebGL, or if the 3D view fails.
// Same core and states as the 3D scene, drawn with CSS; reduced motion stills it.
import { CORE_COLOR, type CoreState } from "./palette";

export default function Deck2D({ core, note }: { core: CoreState; note?: string }) {
  const color = CORE_COLOR[core];
  return (
    <div className={`deck2d deck2d-${core}`} style={{ ["--core" as string]: color }} aria-hidden>
      <div className="deck2d-stars" />
      <div className="deck2d-platform">
        <span className="deck2d-ring r1" />
        <span className="deck2d-ring r2" />
        <span className="deck2d-ring r3" />
      </div>
      <div className="deck2d-core">
        <span className="deck2d-orbit o1" />
        <span className="deck2d-orbit o2" />
        <span className="deck2d-orbit o3" />
        <span className="deck2d-crystal" />
      </div>
      {note && <div className="deck2d-note">{note}</div>}
    </div>
  );
}
