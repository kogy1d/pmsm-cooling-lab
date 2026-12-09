export class ThermalInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ThermalInputError';
  }
}

export class ThermalConvergenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ThermalConvergenceError';
  }
}
