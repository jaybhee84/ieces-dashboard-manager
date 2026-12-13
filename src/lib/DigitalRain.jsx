import { useEffect, useRef } from "react";

const RAIN_CELL = 18;
const RAIN_TRAIL = 16;
const RAIN_GLYPHS = "0123456789ABCDEF<>/+=#";

// Falling digital lines, drawn behind the login card and the dashboard.
export default function DigitalRain({
  className,
  color = "#38bdf8",
  headColor = "#e0f2fe",
  opacity = 0.55,
}) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d");
    let columns = [];
    let rows = 0;

    const draw = () => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      columns.forEach((column, x) => {
        const head = Math.floor(column.y);
        for (let i = 0; i < RAIN_TRAIL; i += 1) {
          context.globalAlpha = (1 - i / RAIN_TRAIL) * opacity;
          context.fillStyle = i === 0 ? headColor : color;
          const glyph = Math.abs((x * 31 + (head - i) * 17) % RAIN_GLYPHS.length);
          context.fillText(RAIN_GLYPHS[glyph], x * RAIN_CELL, (head - i) * RAIN_CELL);
        }
        column.y += column.speed;
        if (head - RAIN_TRAIL > rows) column.y = -Math.random() * rows;
      });
    };

    const resize = () => {
      canvas.width = canvas.clientWidth;
      canvas.height = canvas.clientHeight;
      context.font = "14px Consolas, monospace";
      rows = Math.ceil(canvas.height / RAIN_CELL);
      columns = Array.from({ length: Math.ceil(canvas.width / RAIN_CELL) }, () => ({
        y: Math.random() * rows * 2 - rows,
        speed: 0.25 + Math.random() * 0.45,
      }));
      draw();
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = still ? null : setInterval(draw, 50);
    return () => {
      observer.disconnect();
      clearInterval(timer);
    };
  }, [color, headColor, opacity]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
