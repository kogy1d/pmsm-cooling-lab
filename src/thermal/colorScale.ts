import { Color, SRGBColorSpace } from 'three';

export const COLOR_SCALE_MIN_C = 25;
export const COLOR_SCALE_MAX_C = 125;
export const COLOR_SCALE_EXTENDED_MAX_C = 180;

type Rgb = readonly [red: number, green: number, blue: number];

const COLOR_STOPS: readonly { temperatureC: number; rgb: Rgb }[] = Object.freeze([
  { temperatureC: COLOR_SCALE_MIN_C, rgb: [0, 0, 255] },
  { temperatureC: 55, rgb: [0, 255, 255] },
  { temperatureC: 85, rgb: [255, 255, 0] },
]);

function sampleColor(value: number, maximumC: number): Rgb {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('Temperature must be a finite number.');
  }
  if (maximumC !== COLOR_SCALE_MAX_C && maximumC !== COLOR_SCALE_EXTENDED_MAX_C) {
    throw new RangeError('Temperature scale maximum must be 125 or 180 °C.');
  }
  // Clamp only the color sample; callers retain the original temperature.
  const temperatureC = Math.min(maximumC, Math.max(COLOR_SCALE_MIN_C, value));
  for (let index = 1; index < COLOR_STOPS.length; index += 1) {
    const lower = COLOR_STOPS[index - 1];
    const upper = COLOR_STOPS[index];
    if (temperatureC <= upper.temperatureC) {
      const fraction = (temperatureC - lower.temperatureC) / (upper.temperatureC - lower.temperatureC);
      return [
        Math.round(lower.rgb[0] + (upper.rgb[0] - lower.rgb[0]) * fraction),
        Math.round(lower.rgb[1] + (upper.rgb[1] - lower.rgb[1]) * fraction),
        Math.round(lower.rgb[2] + (upper.rgb[2] - lower.rgb[2]) * fraction),
      ];
    }
  }
  const lower = COLOR_STOPS[COLOR_STOPS.length - 1];
  const fraction = (temperatureC - lower.temperatureC) / (maximumC - lower.temperatureC);
  return [
    Math.round(lower.rgb[0] + (255 - lower.rgb[0]) * fraction),
    Math.round(lower.rgb[1] + (0 - lower.rgb[1]) * fraction),
    Math.round(lower.rgb[2] + (0 - lower.rgb[2]) * fraction),
  ];
}

/** Fixed blue -> cyan -> yellow -> red CSS color for a selectable absolute scale. */
export function temperatureToCss(value: number, maximumC: number = COLOR_SCALE_MAX_C): string {
  const [red, green, blue] = sampleColor(value, maximumC);
  return `rgb(${red}, ${green}, ${blue})`;
}

/** Returns a new Three.js color each time, with channels interpreted as sRGB. */
export function temperatureToThreeColor(value: number, maximumC: number = COLOR_SCALE_MAX_C): import('three').Color {
  const [red, green, blue] = sampleColor(value, maximumC);
  return new Color().setRGB(red / 255, green / 255, blue / 255, SRGBColorSpace);
}

export function colorScaleGradientCss(maximumC: number = COLOR_SCALE_MAX_C): string {
  if (maximumC !== COLOR_SCALE_MAX_C && maximumC !== COLOR_SCALE_EXTENDED_MAX_C) {
    throw new RangeError('Temperature scale maximum must be 125 or 180 °C.');
  }
  const stops = [25, 55, 85, maximumC].map((temperature) => {
    const position = ((temperature - 25) / (maximumC - 25)) * 100;
    return `${temperatureToCss(temperature, maximumC)} ${position.toFixed(2)}%`;
  });
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}
