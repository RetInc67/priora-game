import type {DrivetrainInput, DrivetrainState} from '../physics/drivetrain';

// Move only the clutch. Once rolling, all changes of gear remain explicit.
export function assistClutch(
  input: DrivetrainInput & {brake: number},
  drive: DrivetrainState,
  speedKmh: number,
  previous: number,
  dt: number,
): number {
  if (!input.gearRequest && drive.gear === 'N' && input.throttle > 0.05 && speedKmh < 2)
    input.gearRequest = '1';
  // A locked front axle can drag the engine below idle even at road speed.
  const braking = input.brake > 0.7 || (input.brake > 0.05 && drive.telemetry.rpm < 1250);
  const open =
    braking ||
    !!input.gearRequest ||
    drive.ignition !== 'running' ||
    (speedKmh < 6 && (input.throttle < 0.04 || input.brake > 0.1));
  const rate = speedKmh > 8 ? 5 : drive.telemetry.rpm > 1450 ? 1.65 : 0.65;
  const position = open ? 1 : Math.max(0, previous - rate * dt);
  input.clutchPedal = Math.max(input.clutchPedal, position);
  return position;
}
