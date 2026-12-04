// Where the 3D labels (drei <Html>) live in the page. Left to itself, <Html> follows the
// canvas's event target, which changes while the canvas unmounts; a label then tries to remove
// itself from the wrong parent and React throws on leaving the Deck. One fixed parent per canvas
// avoids that.
import { useMemo, type RefObject } from "react";
import { useThree } from "@react-three/fiber";

export function useLabelPortal(): RefObject<HTMLElement> {
  const gl = useThree((s) => s.gl);
  return useMemo(
    () => ({ current: gl.domElement.parentElement as HTMLElement }),
    [gl],
  );
}
