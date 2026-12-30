import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Key } from "@lichess-org/chessground/types";
import { useEffect, useRef } from "react";

function parseShapeTags(tags: readonly string[]): DrawShape[] {
  const out: DrawShape[] = [];
  for (const tag of tags) {
    const color =
      tag[0] === "G"
        ? "green"
        : tag[0] === "R"
          ? "red"
          : tag[0] === "B"
            ? "blue"
            : "yellow";
    const orig = tag.slice(1, 3) as Key;
    const dest = tag.length >= 5 ? (tag.slice(3, 5) as Key) : undefined;
    if (orig.length === 2) {
      out.push(dest ? { orig, dest, brush: color } : { orig, brush: color });
    }
  }
  return out;
}

export function BoardView(props: {
  readonly fen: string;
  readonly orientation: "white" | "black";
  readonly shapes?: readonly string[];
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Api | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    apiRef.current = Chessground(hostRef.current, {
      fen: props.fen,
      orientation: props.orientation,
      viewOnly: true,
      coordinates: true,
      drawable: {
        autoShapes: parseShapeTags(props.shapes ?? []),
      },
    });
    return () => {
      apiRef.current?.destroy();
      apiRef.current = null;
    };
  }, []);

  useEffect(() => {
    apiRef.current?.set({
      fen: props.fen,
      orientation: props.orientation,
      drawable: {
        autoShapes: parseShapeTags(props.shapes ?? []),
      },
    });
  }, [props.fen, props.orientation, props.shapes]);

  return (
    <div
      className="board-shell"
      aria-label="Chess board"
      data-fen={props.fen}
    >
      <div ref={hostRef} className="board-mount" />
    </div>
  );
}
