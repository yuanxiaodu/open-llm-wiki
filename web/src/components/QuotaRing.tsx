import { quotaFraction } from "../members.ts";

// 实时额度圆环（2026-12-29）：侧栏底部账户区的小环（16px）与设置页额度节的大环（72px）
// 共用这一个组件，替换旧的仪表盘图标与 quota-bar 进度条。
//
// 形状口径：viewBox 20×20，轨道与进度都是 cx=10 cy=10 r=8 的圆，strokeWidth=3；
// 进度用 strokeDasharray = frac×周长 画弧长，rotate(-90 10 10) 让起点在 12 点钟方向。
// frac 来自 members.ts 的 quotaFraction（null/≤0 额度=满环 1，超用 clamp 1）。
//
// 配色口径：用尽（有限额度且 used >= quota）→ 错误色 var(--err-text)；
// 其余（含无限/自定义 Key 的满环）→ 站点绿 #1f7a5c——满环不等于"用尽"。
// customKey 是防御性判据：配置自定义 Key 后后端已把 token_quota 折算为 null，
// 万一旧快照还带着有限额度，也不画错误色（人不受本站额度限制）。
//
// 纯装饰：aria-hidden；剩余/已用的人话由调用方的 tooltip 与 aria-label 给
// （AccountMenu 的 quota-tip、设置页的大字文案），读屏不重复念两遍。
// frac=0 时不画进度弧：strokeLinecap=round 会把零长 dash 画成 12 点钟方向的一颗
// 小圆点，"还没用过"看起来像"用了一点点"。

export function QuotaRing({
  used,
  quota,
  customKey = false,
  size = 16,
}: {
  used: number;
  quota: number | null;
  customKey?: boolean;
  size?: number;
}) {
  const frac = quotaFraction(used, quota);
  const c = 2 * Math.PI * 8;
  const exhausted = !customKey && quota !== null && used >= quota;
  const color = exhausted ? "var(--err-text)" : "#1f7a5c";
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8" fill="none" stroke="#ececec" strokeWidth="3" />
      {frac > 0 && (
        <circle
          cx="10"
          cy="10"
          r="8"
          fill="none"
          stroke={color}
          strokeWidth="3"
          strokeDasharray={`${frac * c} ${c}`}
          strokeLinecap="round"
          transform="rotate(-90 10 10)"
        />
      )}
    </svg>
  );
}
