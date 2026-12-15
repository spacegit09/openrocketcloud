// The flight video's test material, for its browser test (flight-video-e2e.mjs) and the local
// site's demo logbook (scripts/dev-site.mjs): a launch video made with ffmpeg, an altimeter's
// data for it and OpenRocket's simulation of the flight.
import { execFileSync } from 'node:child_process';

export const ff = (...args) => execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);

/** A 12 s, 1280×720 video at `file` of a rocket lifting off 4.0 s in, with countdown beeps and then the motor's roar from 4.0 s. */
export function launchVideo(file) {
  ff('-f', 'lavfi', '-i', 'color=c=0x334155:s=1280x720:r=30:d=12', '-f', 'lavfi', '-i', 'color=c=white:s=40x160:r=30:d=12', '-f', 'lavfi', '-i', 'color=c=orange:s=30x60:r=30:d=12',
    '-f', 'lavfi', '-i', "aevalsrc='0.01*(random(0)-0.5)+if(between(t,4,6),0.9*(random(1)-0.5),0)+if(lt(mod(t,1),0.12)*between(t,0.9,3.5),0.25*sin(2*PI*880*t),0)':s=48000:d=12",
    '-filter_complex', "[0][1]overlay=x=620:y='if(lt(t,4),500,500-(t-4)*(t-4)*80)':eval=frame[a];[a][2]overlay=x=625:y='660-(t-4)*(t-4)*80':eval=frame:enable='between(t,4,7)'[v]",
    '-map', '[v]', '-map', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-shortest', file);
}

/** An altimeter's flight: on the pad 5 s, liftoff at 5.0 s, 1.2 s of thrust; gyros pitching 8°/s for 3 s. */
export function altimeter() {
  const rows = [];
  let hgt = 0;
  let v = 0;
  let seed = 11;
  const noise = (a) => (((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5) * a;
  for (let i = 0; i <= 2000; i++) {
    const t = i * 0.02;
    const T = t - 5;
    let a = 0;
    if (T >= 0 && T < 1.2) a = 90;
    else if (T >= 1.2 && (hgt > 0 || v > 0)) a = -9.81 - 0.0015 * v * Math.abs(v);
    v += a * 0.02;
    hgt = Math.max(0, hgt + v * 0.02);
    if (hgt === 0 && T > 1) v = 0;
    if (T > 10 && v < -7) v = -7;
    const felt = T < 0 || hgt === 0 ? 9.81 : a + 9.81;
    rows.push([+t.toFixed(2), +(hgt + noise(0.4)).toFixed(2), +(felt + noise(0.3)).toFixed(2),
      +(0.6 + noise(0.2) + (T > 0.5 && T < 3.5 ? 8 : 0)).toFixed(2), +(-0.4 + noise(0.2)).toFixed(2), +(0.1 + noise(0.2)).toFixed(2)]);
  }
  return {
    name: 'Altimeter', source: 'entered', time: 's', offset: 0,
    columns: [{ q: 'altitude', unit: 'm', name: 'Altitude' }, { q: 'acceleration', unit: 'm/s²', name: 'Acceleration' },
      { q: 'rate', unit: 'deg/s', name: 'Gyro X' }, { q: 'rate', unit: 'deg/s', name: 'Gyro Y' }, { q: 'rate', unit: 'deg/s', name: 'Gyro Z' }],
    rows,
  };
}

/** OpenRocket's simulation of it: 8% higher, from launch at 0 s. */
export function simulation() {
  const rows = [];
  let hgt = 0;
  let v = 0;
  for (let i = 0; i <= 700; i++) {
    const t = i * 0.05;
    let a = t < 1.2 ? 95 : -9.81 - 0.0014 * v * Math.abs(v);
    if (hgt <= 0 && t > 1.2) a = 0;
    v += a * 0.05;
    hgt = Math.max(0, hgt + v * 0.05);
    if (t > 10 && v < -7) v = -7;
    rows.push([+t.toFixed(2), +hgt.toFixed(2), +v.toFixed(2), +a.toFixed(2), +((90 - Math.min(20, t * 4)) * Math.PI / 180).toFixed(4), 0]);
  }
  return {
    name: 'Rocket: Simulation 1', source: 'openrocket', time: 's', offset: 0, from: { design: 'Rocket', simulation: 'Simulation 1' },
    columns: [{ q: 'altitude', unit: 'm', name: 'Altitude' }, { q: 'velocity', unit: 'm/s', name: 'Vertical velocity' }, { q: 'acceleration', unit: 'm/s²', name: 'Vertical acceleration' },
      { q: 'angle', unit: 'rad', name: 'Vertical orientation (zenith)' }, { q: 'rate', unit: 'rad/s', name: 'Roll rate' }],
    rows,
  };
}
