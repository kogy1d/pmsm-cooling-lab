export type CoolantId = 'water' | 'dowtherm_sr1_50' | 'atf_oil';

export interface CoolantProperties {
  densityKgM3: number;
  specificHeatJKgK: number;
  thermalConductivityWmK: number;
  viscosityPaS: number;
}

interface CoolantPropertyPoint extends CoolantProperties {
  tempC: number;
}

export const COOLANT_LABELS: Record<CoolantId, string> = {
  water: '水',
  dowtherm_sr1_50: 'Dowtherm SR-1（50% 乙二醇）',
  atf_oil: '车规 ATF 电驱导热油（DEXRON-VI）',
};

// Ten-degree teaching tables. Each property is monotonic over 5–95 °C;
// the water 35 °C and Dowtherm SR-1 50% 40 °C rows are fixed anchors.
const COOLANT_TABLES: Record<CoolantId, readonly CoolantPropertyPoint[]> = {
  water: [
    { tempC: 5, densityKgM3: 999.966, specificHeatJKgK: 4210, thermalConductivityWmK: 0.571, viscosityPaS: 1.519e-3 },
    { tempC: 15, densityKgM3: 999.102, specificHeatJKgK: 4195, thermalConductivityWmK: 0.586, viscosityPaS: 1.139e-3 },
    { tempC: 25, densityKgM3: 997.075, specificHeatJKgK: 4183, thermalConductivityWmK: 0.607, viscosityPaS: 0.890e-3 },
    { tempC: 35, densityKgM3: 994, specificHeatJKgK: 4180, thermalConductivityWmK: 0.620, viscosityPaS: 0.720e-3 },
    { tempC: 45, densityKgM3: 990.2, specificHeatJKgK: 4179, thermalConductivityWmK: 0.631, viscosityPaS: 0.596e-3 },
    { tempC: 55, densityKgM3: 985.7, specificHeatJKgK: 4178, thermalConductivityWmK: 0.640, viscosityPaS: 0.504e-3 },
    { tempC: 65, densityKgM3: 980.5, specificHeatJKgK: 4178, thermalConductivityWmK: 0.648, viscosityPaS: 0.434e-3 },
    { tempC: 75, densityKgM3: 974.9, specificHeatJKgK: 4178, thermalConductivityWmK: 0.654, viscosityPaS: 0.378e-3 },
    { tempC: 85, densityKgM3: 968.7, specificHeatJKgK: 4177, thermalConductivityWmK: 0.660, viscosityPaS: 0.332e-3 },
    { tempC: 95, densityKgM3: 962.0, specificHeatJKgK: 4177, thermalConductivityWmK: 0.666, viscosityPaS: 0.294e-3 },
  ],
  dowtherm_sr1_50: [
    { tempC: 5, densityKgM3: 1080.0, specificHeatJKgK: 3335, thermalConductivityWmK: 0.412, viscosityPaS: 4.90e-3 },
    { tempC: 15, densityKgM3: 1074.0, specificHeatJKgK: 3343, thermalConductivityWmK: 0.404, viscosityPaS: 3.50e-3 },
    { tempC: 25, densityKgM3: 1069.0, specificHeatJKgK: 3352, thermalConductivityWmK: 0.398, viscosityPaS: 2.66e-3 },
    { tempC: 35, densityKgM3: 1067.2, specificHeatJKgK: 3358, thermalConductivityWmK: 0.396, viscosityPaS: 2.43e-3 },
    { tempC: 40, densityKgM3: 1064.9, specificHeatJKgK: 3361, thermalConductivityWmK: 0.394, viscosityPaS: 2.26e-3 },
    { tempC: 45, densityKgM3: 1060.5, specificHeatJKgK: 3372, thermalConductivityWmK: 0.389, viscosityPaS: 1.88e-3 },
    { tempC: 55, densityKgM3: 1055.8, specificHeatJKgK: 3384, thermalConductivityWmK: 0.384, viscosityPaS: 1.58e-3 },
    { tempC: 65, densityKgM3: 1050.8, specificHeatJKgK: 3397, thermalConductivityWmK: 0.379, viscosityPaS: 1.34e-3 },
    { tempC: 75, densityKgM3: 1045.6, specificHeatJKgK: 3410, thermalConductivityWmK: 0.374, viscosityPaS: 1.15e-3 },
    { tempC: 85, densityKgM3: 1040.2, specificHeatJKgK: 3424, thermalConductivityWmK: 0.369, viscosityPaS: 0.99e-3 },
    { tempC: 95, densityKgM3: 1034.7, specificHeatJKgK: 3438, thermalConductivityWmK: 0.364, viscosityPaS: 0.86e-3 },
  ],
  atf_oil: [
    { tempC: 5, densityKgM3: 866.0, specificHeatJKgK: 1895, thermalConductivityWmK: 0.144, viscosityPaS: 48.0e-3 },
    { tempC: 15, densityKgM3: 859.5, specificHeatJKgK: 1932, thermalConductivityWmK: 0.142, viscosityPaS: 29.5e-3 },
    { tempC: 25, densityKgM3: 853.0, specificHeatJKgK: 1970, thermalConductivityWmK: 0.141, viscosityPaS: 19.2e-3 },
    { tempC: 35, densityKgM3: 846.5, specificHeatJKgK: 2008, thermalConductivityWmK: 0.139, viscosityPaS: 13.4e-3 },
    { tempC: 45, densityKgM3: 840.0, specificHeatJKgK: 2046, thermalConductivityWmK: 0.138, viscosityPaS: 9.60e-3 },
    { tempC: 55, densityKgM3: 833.5, specificHeatJKgK: 2084, thermalConductivityWmK: 0.136, viscosityPaS: 7.20e-3 },
    { tempC: 65, densityKgM3: 827.0, specificHeatJKgK: 2122, thermalConductivityWmK: 0.135, viscosityPaS: 5.55e-3 },
    { tempC: 75, densityKgM3: 820.5, specificHeatJKgK: 2160, thermalConductivityWmK: 0.133, viscosityPaS: 4.40e-3 },
    { tempC: 85, densityKgM3: 814.0, specificHeatJKgK: 2198, thermalConductivityWmK: 0.132, viscosityPaS: 3.58e-3 },
    { tempC: 95, densityKgM3: 807.5, specificHeatJKgK: 2236, thermalConductivityWmK: 0.130, viscosityPaS: 2.96e-3 },
  ],
};

function interpolate(lower: number, upper: number, fraction: number): number {
  return lower + (upper - lower) * fraction;
}

/** Return coolant properties by piecewise-linear interpolation in °C. */
export function getCoolantProperties(id: CoolantId, tempC: number): CoolantProperties {
  if (!Object.hasOwn(COOLANT_TABLES, id)) {
    throw new TypeError(`Unsupported coolantId: ${String(id)}.`);
  }
  if (!Number.isFinite(tempC)) {
    throw new TypeError('tempC must be a finite number.');
  }

  const table = COOLANT_TABLES[id];
  if (tempC < table[0].tempC || tempC > table[table.length - 1].tempC) {
    throw new RangeError(`tempC must be within 5–95 °C; received ${tempC}.`);
  }

  for (let index = 0; index < table.length - 1; index += 1) {
    const lower = table[index];
    const upper = table[index + 1];
    if (tempC === lower.tempC) {
      const { densityKgM3, specificHeatJKgK, thermalConductivityWmK, viscosityPaS } = lower;
      return { densityKgM3, specificHeatJKgK, thermalConductivityWmK, viscosityPaS };
    }
    if (tempC >= lower.tempC && tempC <= upper.tempC) {
      const fraction = (tempC - lower.tempC) / (upper.tempC - lower.tempC);
      return {
        densityKgM3: interpolate(lower.densityKgM3, upper.densityKgM3, fraction),
        specificHeatJKgK: interpolate(lower.specificHeatJKgK, upper.specificHeatJKgK, fraction),
        thermalConductivityWmK: interpolate(lower.thermalConductivityWmK, upper.thermalConductivityWmK, fraction),
        viscosityPaS: interpolate(lower.viscosityPaS, upper.viscosityPaS, fraction),
      };
    }
  }

  // The inclusive upper-bound check above normally returns at the last row.
  const last = table[table.length - 1];
  const { densityKgM3, specificHeatJKgK, thermalConductivityWmK, viscosityPaS } = last;
  return { densityKgM3, specificHeatJKgK, thermalConductivityWmK, viscosityPaS };
}
