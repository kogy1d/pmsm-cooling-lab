import type { ThermalSnapshot } from './experiment';

export interface ThermalBreakdownSegment {
  id: string;
  label: string;
  temperatureDropK: number;
  share: number;
  color: string;
}

export function computeThermalBreakdown(snapshot: ThermalSnapshot, hotspotC: number): {
  segments: ThermalBreakdownSegment[];
  totalRiseK: number;
  internalShare: number;
  bottleneckLabel: string;
} {
  const raw = [
    { id: 'water', label: '水路温升', value: snapshot.outletC - snapshot.inletC, color: '#2a9df0' },
    { id: 'film', label: '水膜对流', value: snapshot.nodeTemperatures.jacketWall - snapshot.outletC, color: '#28b7b0' },
    { id: 'contact', label: '过盈配合接触', value: snapshot.nodeTemperatures.statorYoke - snapshot.nodeTemperatures.jacketWall, color: '#7b9f68' },
    { id: 'stator', label: '定子齿轭导热', value: snapshot.nodeTemperatures.statorTeeth - snapshot.nodeTemperatures.statorYoke, color: '#d4b94e' },
    { id: 'insulation', label: '槽绝缘层温差', value: snapshot.nodeTemperatures.winding - snapshot.nodeTemperatures.statorTeeth, color: '#e58c48' },
    { id: 'end', label: '端部悬空温差', value: hotspotC - snapshot.nodeTemperatures.winding, color: '#d95d4b' },
  ];
  const positive = raw.map((item) => ({ ...item, temperatureDropK: Math.max(0, item.value) }));
  const totalPositive = positive.reduce((sum, item) => sum + item.temperatureDropK, 0);
  const segments = positive.map((item) => ({
    ...item,
    share: totalPositive > 0 ? item.temperatureDropK / totalPositive : 0,
  }));
  const internalShare = segments.filter((item) => item.id === 'insulation' || item.id === 'end').reduce((sum, item) => sum + item.share, 0);
  const largest = [...segments].sort((a, b) => b.temperatureDropK - a.temperatureDropK)[0];
  return {
    segments,
    totalRiseK: hotspotC - snapshot.inletC,
    internalShare,
    bottleneckLabel: internalShare >= 0.5 ? '内部槽绝缘+端部' : largest.label,
  };
}

export function coolantLossMechanismLabel(mechanism: string): string {
  if (mechanism === 'winding') return '绕组超温触发';
  if (mechanism === 'magnet') return '永磁退磁触发';
  if (mechanism === 'boiling') return '冷却液沸腾气阻';
  return '安全窗口结束';
}
