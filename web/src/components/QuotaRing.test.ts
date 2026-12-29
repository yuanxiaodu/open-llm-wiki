// 额度圆环（2026-12-29）的源码钉子：与 AccountMenu.test.ts 同一路数——没有 jsdom，
// ?raw 钉形状；比例逻辑（quotaFraction）在 members.test.ts 真跑。这里钉的是 SVG 的
// 承重形状：弧长 dasharray、-90° 起点、轨道/进度同几何，以及"用尽才红"的配色判据。
import { describe, expect, it } from "vitest";

import RING from "./QuotaRing.tsx?raw";

describe("QuotaRing：实时额度圆环", () => {
  it("比例来自 members.ts 的 quotaFraction（判据只有一份）；viewBox 20×20，纯装饰", () => {
    expect(RING).toContain('import { quotaFraction } from "../members.ts";');
    expect(RING).toContain("const frac = quotaFraction(used, quota);");
    expect(RING).toContain('viewBox="0 0 20 20"');
    expect(RING).toContain('aria-hidden="true"');
  });

  it("轨道与进度同几何（cx=10 cy=10 r=8，strokeWidth=3）；弧长=frac×周长，起点 12 点钟", () => {
    expect(RING).toContain('stroke="#ececec"');
    expect(RING).toContain("const c = 2 * Math.PI * 8;");
    expect(RING).toContain("strokeDasharray={`${frac * c} ${c}`}");
    expect(RING).toContain('transform="rotate(-90 10 10)"');
    expect(RING).toContain('strokeLinecap="round"');
    expect(RING.match(/cx="10"\s+cy="10"\s+r="8"/g)).toHaveLength(2);
    expect(RING.match(/strokeWidth="3"/g)).toHaveLength(2);
  });

  it("配色判据：用尽（有限额度且 used>=quota）→ 错误色；其余（含无限/自定义满环）→ 站点绿", () => {
    expect(RING).toContain("const exhausted = !customKey && quota !== null && used >= quota;");
    expect(RING).toContain('const color = exhausted ? "var(--err-text)" : "#1f7a5c";');
  });

  it("尺寸可调（侧栏 16 / 设置页 72），默认 16", () => {
    expect(RING).toContain("size = 16");
    expect(RING).toContain("width={size} height={size}");
  });
});