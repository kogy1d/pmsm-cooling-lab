import { DEFAULT_ENGINEERING_CONFIG, type EngineeringConfig } from '../thermal/engineeringModel';
import { DEFAULT_BOUNDARIES, DEFAULT_ELECTRICAL, type BoundaryConditions, type ElectricalConfig } from '../viewer/geometry';
import type { ResultMode } from './experiment';
export type StoryId = 'daily' | 'heat' | 'hairpin' | 'evtol';
export type StoryViewerMode = 'assembled' | 'half' | 'section';
export interface StoryPreset {
  id: StoryId; label: string; kicker: string; electrical: ElectricalConfig; boundaries: BoundaryConditions; engineering: EngineeringConfig; flowLMin: number;
  resultMode: ResultMode; frameIndex: number; colorMaxC: 125 | 180; resultView: 'guide' | 'engineering'; viewerMode: StoryViewerMode;
}
function engineering(patch: Partial<EngineeringConfig> = {}): EngineeringConfig {
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, ...patch.materials },
    waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway, ...patch.waterway },
    manualLossesW: { ...DEFAULT_ENGINEERING_CONFIG.manualLossesW, ...patch.manualLossesW },
    ...patch,
  };
}
export const STORY_PRESETS: Readonly<Record<StoryId, StoryPreset>> = Object.freeze({
  daily: Object.freeze({
    id: 'daily', label: '日常高速巡航', kicker: '15 kW · 40 A · 健康绿区',
    electrical: { ...DEFAULT_ELECTRICAL }, boundaries: { ...DEFAULT_BOUNDARIES }, engineering: engineering(),
    flowLMin: 4, resultMode: 'steady', frameIndex: 3600, colorMaxC: 125, resultView: 'guide', viewerMode: 'assembled',
  }),
  heat: Object.freeze({
    id: 'heat', label: '酷暑爬坡过热陷阱', kicker: '54 A · 48 ℃ 进水 · 水路无解',
    electrical: { ...DEFAULT_ELECTRICAL, phaseCurrentA: 54, phaseResistanceOhm: 0.08 },
    boundaries: { inletC: 48, ambientC: 40 },
    engineering: engineering({ resistanceTemperatureFeedback: true }),
    flowLMin: 4, resultMode: 'steady', frameIndex: 3600, colorMaxC: 180, resultView: 'guide', viewerMode: 'assembled',
  }),
  hairpin: Object.freeze({
    id: 'hairpin', label: '车规扁线 · 80W 水泵', kicker: '发卡皇冠 · 双路折返 · P–Q',
    electrical: { ...DEFAULT_ELECTRICAL }, boundaries: { ...DEFAULT_BOUNDARIES },
    engineering: engineering({
      materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, wireType: 'hairpin_flat', slotFillFactor: 0.65, insulationId: 'epoxy_potted' },
      waterway: { topology: 'axial_serpentine', turns: 8, widthRatio: 0.72, parallelPaths: 2 },
      pumpId: 'pump_80w', resistanceTemperatureFeedback: true,
    }),
    flowLMin: 4, resultMode: 'steady', frameIndex: 3600, colorMaxC: 180, resultView: 'guide', viewerMode: 'half',
  }),
  evtol: Object.freeze({
    id: 'evtol', label: '飞行汽车极限复飞', kicker: '1290 s · 2.1× 峰值 · 2.2 bar',
    electrical: { ...DEFAULT_ELECTRICAL }, boundaries: { ...DEFAULT_BOUNDARIES },
    engineering: engineering({
      materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, magnetId: 'n45uh', insulationId: 'epoxy_potted' },
      absolutePressureBar: 2.2, missionProfileId: 'evtol_mission',
      resistanceTemperatureFeedback: true, constantTorqueDemagnetizationCompensation: true,
    }),
    flowLMin: 4, resultMode: 'transient', frameIndex: 2580, colorMaxC: 180, resultView: 'engineering', viewerMode: 'half',
  }),
});
export const STORY_ORDER: readonly StoryId[] = ['daily', 'heat', 'hairpin', 'evtol'];
