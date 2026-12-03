import React, { useState, useEffect, useRef } from 'react';
import { BarChart3, TrendingUp } from 'lucide-react';

/**
 * Smoothly animates a numeric KPI value using ease-out cubic easing.
 */
export const AnimatedCounter = ({ value = 0, duration = 600 }) => {
  const target = Number(value) || 0;
  const [displayValue, setDisplayValue] = useState(0);
  const prevRef = useRef(0);

  useEffect(() => {
    const startVal = prevRef.current;
    if (startVal === target) {
      setDisplayValue(target);
      return;
    }

    let rafId = null;
    const startTime = performance.now();

    const tick = (now) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      // Ease-out cubic
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(startVal + (target - startVal) * eased);
      setDisplayValue(current);

      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        prevRef.current = target;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [target, duration]);

  return <span>{displayValue}</span>;
};

/**
 * 7-Day Enquiry & Auto-Reply Activity Bar + SVG Sparkline Panel
 */
export const ActivitySparklinePanel = ({ inquiries = [], sentReplies = [] }) => {
  const [hoveredIdx, setHoveredIdx] = useState(null);

  // Build last 7 days buckets (oldest -> today)
  const days = [];
  const now = new Date();
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const label = offset === 0
      ? 'Today'
      : d.toLocaleDateString('en-US', { weekday: 'short' });
    const fullDate = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    days.push({ key, label, fullDate, enquiries: 0, replies: 0 });
  }

  const dayMap = new Map(days.map(d => [d.key, d]));

  const toDateKey = (raw) => {
    if (!raw) return null;
    const dt = new Date(raw);
    if (Number.isNaN(dt.getTime())) return null;
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  };

  for (const inq of inquiries) {
    const k = toDateKey(inq.timestamp || inq.createdAt);
    if (k && dayMap.has(k)) dayMap.get(k).enquiries += 1;
  }

  for (const rep of sentReplies) {
    const k = toDateKey(rep.sentAt);
    if (k && dayMap.has(k)) dayMap.get(k).replies += 1;
  }

  const maxVal = Math.max(1, ...days.map(d => Math.max(d.enquiries, d.replies)));
  const total7dEnquiries = days.reduce((sum, d) => sum + d.enquiries, 0);
  const total7dReplies = days.reduce((sum, d) => sum + d.replies, 0);

  // Build SVG sparkline path for enquiries trend
  const svgW = 220;
  const svgH = 44;
  const points = days.map((d, idx) => {
    const x = (idx / (days.length - 1)) * (svgW - 12) + 6;
    const y = svgH - 6 - ((d.enquiries / maxVal) * (svgH - 14));
    return { x, y };
  });
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${svgH} L ${points[0].x.toFixed(1)} ${svgH} Z`;

  return (
    <div className="section-panel activity-spark-panel" style={{ marginBottom: '1.5rem' }}>
      <div className="panel-header" style={{ marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div className="panel-title">
          <BarChart3 size={19} style={{ color: 'var(--accent-primary)' }} />
          <span>7-Day Enquiry &amp; Auto-Reply Activity</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            <span style={{ width: '10px', height: '10px', borderRadius: '3px', background: 'var(--accent-primary)', display: 'inline-block' }} />
            <span>Enquiries (<strong style={{ color: 'var(--text-primary)' }}><AnimatedCounter value={total7dEnquiries} /></strong>)</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            <span style={{ width: '10px', height: '10px', borderRadius: '3px', background: 'var(--accent-emerald)', display: 'inline-block' }} />
            <span>Replies Sent (<strong style={{ color: 'var(--text-primary)' }}><AnimatedCounter value={total7dReplies} /></strong>)</span>
          </div>
        </div>
      </div>

      <div className="activity-spark-grid">
        {/* 7-Day Grouped Bar Chart */}
        <div className="activity-bars-container">
          {days.map((d, idx) => {
            const enqHeightPct = d.enquiries > 0 ? Math.max(10, Math.round((d.enquiries / maxVal) * 100)) : 4;
            const repHeightPct = d.replies > 0 ? Math.max(10, Math.round((d.replies / maxVal) * 100)) : 4;
            const isHovered = hoveredIdx === idx;

            return (
              <div
                key={d.key}
                className={`activity-bar-col ${isHovered ? 'hovered' : ''}`}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                {isHovered && (
                  <div className="activity-bar-tooltip">
                    <div style={{ fontWeight: 700, marginBottom: '2px', color: 'var(--text-primary)' }}>{d.fullDate}</div>
                    <div style={{ color: 'var(--accent-secondary)' }}>Enquiries: {d.enquiries}</div>
                    <div style={{ color: 'var(--accent-emerald)' }}>Replies: {d.replies}</div>
                  </div>
                )}

                <div className="activity-bar-pair">
                  <div
                    className="activity-bar enquiry"
                    style={{ height: `${enqHeightPct}%`, opacity: d.enquiries > 0 ? 1 : 0.2 }}
                  />
                  <div
                    className="activity-bar reply"
                    style={{ height: `${repHeightPct}%`, opacity: d.replies > 0 ? 1 : 0.2 }}
                  />
                </div>
                <div className="activity-bar-label">{d.label}</div>
              </div>
            );
          })}
        </div>

        {/* Right Mini Sparkline Trend Summary */}
        <div className="activity-trend-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
            <span style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Enquiry Pulse
            </span>
            <TrendingUp size={15} style={{ color: 'var(--accent-emerald)' }} />
          </div>

          <svg viewBox={`0 0 ${svgW} ${svgH}`} style={{ width: '100%', height: '52px', overflow: 'visible' }}>
            <defs>
              <linearGradient id="sparkAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.32" />
                <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0.0" />
              </linearGradient>
            </defs>
            <path d={areaPath} fill="url(#sparkAreaGrad)" />
            <path d={linePath} fill="none" stroke="var(--accent-primary)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            {points.map((p, i) => (
              <circle
                key={i}
                cx={p.x}
                cy={p.y}
                r={days[i].enquiries > 0 ? 3 : 2}
                fill={days[i].enquiries > 0 ? 'var(--accent-primary)' : 'var(--text-muted)'}
              />
            ))}
          </svg>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: '0.5rem', paddingTop: '0.5rem', borderTop: '1px solid var(--glass-border)' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Today&apos;s Enquiries</span>
            <span style={{ fontSize: '1.1rem', fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)' }}>
              <AnimatedCounter value={days[days.length - 1].enquiries} />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
