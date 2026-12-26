/**
 * Timetable, seat layouts and fares: static reference data plus pure functions, shared by the
 * browser (to render) and the server (to decide). The server never trusts values computed by
 * the browser; it recomputes fares, segments and seats from this module.
 *
 * Sample timetable for demonstration. Distances and timings are approximate.
 */
import { addDays, hhmm, istMidnight, weekday } from './time.js';

/** Advance reservation period, in days. */
export const ARP_DAYS = 60;
/** Reservation chart is prepared this long before departure from the boarding station. */
export const CHART_HOURS = 4;

export const STATIONS = {
  NDLS: 'New Delhi',
  BCT: 'Mumbai Central',
  CSMT: 'Mumbai CSMT',
  HWH: 'Howrah Jn',
  MAS: 'Chennai Central',
  SBC: 'KSR Bengaluru',
  SC: 'Secunderabad Jn',
  ADI: 'Ahmedabad Jn',
  JP: 'Jaipur Jn',
  LKO: 'Lucknow Charbagh',
  PNBE: 'Patna Jn',
  BPL: 'Bhopal Jn',
  NGP: 'Nagpur Jn',
  PUNE: 'Pune Jn',
  GHY: 'Guwahati',
  TVC: 'Thiruvananthapuram Central',
  ERS: 'Ernakulam Jn',
  CNB: 'Kanpur Central',
  PRYJ: 'Prayagraj Jn',
  BSB: 'Varanasi Jn',
  AGC: 'Agra Cantt',
  ST: 'Surat',
  BRC: 'Vadodara Jn',
  KOTA: 'Kota Jn',
  ET: 'Itarsi Jn',
  VGLJ: 'V. Lakshmibai Jhansi',
  GWL: 'Gwalior Jn',
  VSKP: 'Visakhapatnam',
  BZA: 'Vijayawada Jn',
  BBS: 'Bhubaneswar',
  CDG: 'Chandigarh',
  JAT: 'Jammu Tawi',
  GNC: 'Gandhinagar Capital',
  DHN: 'Dhanbad Jn',
  MMR: 'Manmad Jn',
  GTL: 'Guntakal Jn',
  CBE: 'Coimbatore Jn',
  MAQ: 'Mangaluru Central',
  UBL: 'Hubballi Jn',
  MAO: 'Madgaon',
};
export const CLASSES = {
  '1A': { name: 'AC First Class', rate: 3.85, res: 60, coaches: 1, pre: 'H', ac: 1 },
  '2A': { name: 'AC 2 Tier', rate: 2.3, res: 50, coaches: 2, pre: 'A', ac: 1 },
  '3A': { name: 'AC 3 Tier', rate: 1.62, res: 40, coaches: 3, pre: 'B', ac: 1 },
  SL: { name: 'Sleeper', rate: 0.6, res: 20, coaches: 4, pre: 'S', ac: 0 },
  EC: { name: 'Exec. Chair Car', rate: 2.95, res: 60, coaches: 1, pre: 'E', ac: 1 },
  CC: { name: 'AC Chair Car', rate: 1.42, res: 40, coaches: 3, pre: 'C', ac: 1 },
  '2S': { name: 'Second Sitting', rate: 0.37, res: 15, coaches: 2, pre: 'D', ac: 0 },
};
export const QUOTAS = { GN: 'General', LD: 'Ladies', SS: 'Lower Berth / Sr. Citizen', TQ: 'Tatkal' };
export const BERTHS = {
  LB: 'Lower',
  MB: 'Middle',
  UB: 'Upper',
  SL: 'Side Lower',
  SU: 'Side Upper',
  WS: 'Window',
  MS: 'Middle',
  AS: 'Aisle',
};
export const TTYPES = {
  RAJ: 'Rajdhani',
  SHT: 'Shatabdi',
  VB: 'Vande Bharat',
  DUR: 'Duronto',
  SF: 'Superfast',
  EXP: 'Mail/Express',
};
const TRAIN_DEFS = [
  {
    no: '12951',
    rno: '12952',
    name: 'Mumbai Rajdhani',
    rname: 'New Delhi Rajdhani',
    type: 'RAJ',
    dep: '17:00',
    rdep: '16:55',
    speed: 88,
    days: '1111111',
    cls: ['1A', '2A', '3A'],
    route: [
      ['BCT', 0],
      ['ST', 263],
      ['BRC', 392],
      ['KOTA', 920],
      ['NDLS', 1386],
    ],
  },
  {
    no: '12301',
    rno: '12302',
    name: 'Howrah Rajdhani',
    rname: 'New Delhi Rajdhani',
    type: 'RAJ',
    dep: '16:50',
    rdep: '16:55',
    speed: 84,
    days: '1111111',
    cls: ['1A', '2A', '3A'],
    route: [
      ['HWH', 0],
      ['DHN', 259],
      ['PRYJ', 819],
      ['CNB', 1013],
      ['NDLS', 1451],
    ],
  },
  {
    no: '12002',
    rno: '12001',
    name: 'Bhopal Shatabdi',
    rname: 'New Delhi Shatabdi',
    type: 'SHT',
    dep: '06:00',
    rdep: '15:15',
    speed: 92,
    days: '1111111',
    cls: ['EC', 'CC'],
    route: [
      ['NDLS', 0],
      ['AGC', 195],
      ['GWL', 313],
      ['VGLJ', 410],
      ['BPL', 702],
    ],
  },
  {
    no: '22436',
    rno: '22435',
    name: 'Varanasi Vande Bharat',
    rname: 'New Delhi Vande Bharat',
    type: 'VB',
    dep: '06:00',
    rdep: '15:00',
    speed: 96,
    days: '1110111',
    cls: ['EC', 'CC'],
    route: [
      ['NDLS', 0],
      ['CNB', 440],
      ['PRYJ', 634],
      ['BSB', 759],
    ],
  },
  {
    no: '20901',
    rno: '20902',
    name: 'Gandhinagar Vande Bharat',
    rname: 'Mumbai Vande Bharat',
    type: 'VB',
    dep: '06:10',
    rdep: '14:05',
    speed: 90,
    days: '1101111',
    cls: ['EC', 'CC'],
    route: [
      ['BCT', 0],
      ['ST', 263],
      ['BRC', 392],
      ['ADI', 491],
      ['GNC', 520],
    ],
  },
  {
    no: '12627',
    rno: '12628',
    name: 'Karnataka Express',
    rname: 'Karnataka Express',
    type: 'SF',
    dep: '19:20',
    rdep: '20:20',
    speed: 58,
    days: '1111111',
    cls: ['2A', '3A', 'SL'],
    route: [
      ['SBC', 0],
      ['GTL', 300],
      ['MMR', 1040],
      ['BPL', 1490],
      ['VGLJ', 1780],
      ['AGC', 1975],
      ['NDLS', 2170],
    ],
  },
  {
    no: '12621',
    rno: '12622',
    name: 'Tamil Nadu Express',
    rname: 'Tamil Nadu Express',
    type: 'SF',
    dep: '22:00',
    rdep: '21:05',
    speed: 62,
    days: '1111111',
    cls: ['1A', '2A', '3A', 'SL'],
    route: [
      ['MAS', 0],
      ['BZA', 431],
      ['NGP', 1093],
      ['BPL', 1483],
      ['VGLJ', 1774],
      ['GWL', 1872],
      ['AGC', 1990],
      ['NDLS', 2182],
    ],
  },
  {
    no: '12137',
    rno: '12138',
    name: 'Punjab Mail',
    rname: 'Punjab Mail',
    type: 'EXP',
    dep: '19:35',
    rdep: '05:15',
    speed: 54,
    days: '1111111',
    cls: ['1A', '2A', '3A', 'SL'],
    route: [
      ['CSMT', 0],
      ['MMR', 258],
      ['ET', 700],
      ['BPL', 790],
      ['VGLJ', 1081],
      ['GWL', 1179],
      ['AGC', 1297],
      ['NDLS', 1491],
    ],
  },
  {
    no: '12424',
    rno: '12423',
    name: 'Dibrugarh Rajdhani',
    rname: 'New Delhi Rajdhani',
    type: 'RAJ',
    dep: '16:20',
    rdep: '20:55',
    speed: 80,
    days: '1111111',
    cls: ['1A', '2A', '3A'],
    route: [
      ['NDLS', 0],
      ['CNB', 440],
      ['PNBE', 997],
      ['GHY', 1950],
    ],
  },
  {
    no: '12626',
    rno: '12625',
    name: 'Kerala Express',
    rname: 'Kerala Express',
    type: 'SF',
    dep: '20:10',
    rdep: '12:15',
    speed: 58,
    days: '1111111',
    cls: ['2A', '3A', 'SL'],
    route: [
      ['NDLS', 0],
      ['AGC', 195],
      ['BPL', 702],
      ['NGP', 1092],
      ['BZA', 1754],
      ['CBE', 2564],
      ['ERS', 2760],
      ['TVC', 3032],
    ],
  },
  {
    no: '12015',
    rno: '12016',
    name: 'Ajmer Shatabdi',
    rname: 'New Delhi Shatabdi',
    type: 'SHT',
    dep: '06:10',
    rdep: '17:40',
    speed: 78,
    days: '1111111',
    cls: ['EC', 'CC'],
    route: [
      ['NDLS', 0],
      ['JP', 308],
    ],
  },
  {
    no: '12127',
    rno: '12128',
    name: 'Pune Intercity',
    rname: 'Mumbai Intercity',
    type: 'SF',
    dep: '06:40',
    rdep: '18:00',
    speed: 60,
    days: '1111111',
    cls: ['CC', '2S'],
    route: [
      ['CSMT', 0],
      ['PUNE', 192],
    ],
  },
  {
    no: '12839',
    rno: '12840',
    name: 'Chennai Mail',
    rname: 'Howrah Mail',
    type: 'SF',
    dep: '23:55',
    rdep: '23:45',
    speed: 58,
    days: '1111111',
    cls: ['1A', '2A', '3A', 'SL'],
    route: [
      ['HWH', 0],
      ['BBS', 441],
      ['VSKP', 880],
      ['BZA', 1229],
      ['MAS', 1661],
    ],
  },
  {
    no: '12723',
    rno: '12724',
    name: 'Telangana Express',
    rname: 'Telangana Express',
    type: 'SF',
    dep: '06:00',
    rdep: '16:00',
    speed: 62,
    days: '1111111',
    cls: ['2A', '3A', 'SL'],
    route: [
      ['SC', 0],
      ['NGP', 581],
      ['BPL', 971],
      ['VGLJ', 1262],
      ['AGC', 1457],
      ['NDLS', 1660],
    ],
  },
  {
    no: '12471',
    rno: '12472',
    name: 'Swaraj Express',
    rname: 'Swaraj Express',
    type: 'SF',
    dep: '11:00',
    rdep: '06:15',
    speed: 57,
    days: '1010100',
    cls: ['2A', '3A', 'SL'],
    route: [
      ['BCT', 0],
      ['BRC', 392],
      ['KOTA', 920],
      ['NDLS', 1386],
      ['JAT', 1960],
    ],
  },
  {
    no: '12229',
    rno: '12230',
    name: 'Lucknow Mail',
    rname: 'Lucknow Mail',
    type: 'EXP',
    dep: '22:00',
    rdep: '22:05',
    speed: 60,
    days: '1111111',
    cls: ['1A', '2A', '3A', 'SL'],
    route: [
      ['LKO', 0],
      ['NDLS', 492],
    ],
  },
  {
    no: '12011',
    rno: '12012',
    name: 'Kalka Shatabdi',
    rname: 'New Delhi Shatabdi',
    type: 'SHT',
    dep: '07:40',
    rdep: '12:30',
    speed: 84,
    days: '1111111',
    cls: ['EC', 'CC'],
    route: [
      ['NDLS', 0],
      ['CDG', 244],
    ],
  },
  {
    no: '12027',
    rno: '12028',
    name: 'Bengaluru Shatabdi',
    rname: 'Chennai Shatabdi',
    type: 'SHT',
    dep: '17:30',
    rdep: '06:00',
    speed: 72,
    days: '1111101',
    cls: ['EC', 'CC'],
    route: [
      ['MAS', 0],
      ['SBC', 362],
    ],
  },
  {
    no: '12657',
    rno: '12658',
    name: 'Bengaluru Mail',
    rname: 'Chennai Mail',
    type: 'SF',
    dep: '22:40',
    rdep: '22:50',
    speed: 56,
    days: '1111111',
    cls: ['1A', '2A', '3A', 'SL'],
    route: [
      ['MAS', 0],
      ['SBC', 362],
    ],
  },
  {
    no: '12133',
    rno: '12134',
    name: 'Mangaluru Express',
    rname: 'Mumbai Express',
    type: 'SF',
    dep: '22:02',
    rdep: '14:10',
    speed: 50,
    days: '1111111',
    cls: ['2A', '3A', 'SL'],
    route: [
      ['CSMT', 0],
      ['MAO', 588],
      ['MAQ', 905],
    ],
  },
  {
    no: '12259',
    rno: '12260',
    name: 'Sealdah Duronto',
    rname: 'New Delhi Duronto',
    type: 'DUR',
    dep: '18:50',
    rdep: '19:40',
    speed: 86,
    days: '0101010',
    cls: ['1A', '2A', '3A', 'SL'],
    route: [
      ['HWH', 0],
      ['NDLS', 1451],
    ],
  },
  {
    no: '17317',
    rno: '17318',
    name: 'Hubballi Express',
    rname: 'Dadar Express',
    type: 'EXP',
    dep: '18:30',
    rdep: '21:10',
    speed: 48,
    days: '1111111',
    cls: ['2A', '3A', 'SL'],
    route: [
      ['CSMT', 0],
      ['PUNE', 192],
      ['UBL', 780],
    ],
  },
  {
    no: '12957',
    rno: '12958',
    name: 'Swarna Jayanti Rajdhani',
    rname: 'Ahmedabad Rajdhani',
    type: 'RAJ',
    dep: '17:40',
    rdep: '19:55',
    speed: 78,
    days: '1111111',
    cls: ['1A', '2A', '3A'],
    route: [
      ['ADI', 0],
      ['JP', 626],
      ['NDLS', 934],
    ],
  },
];
function buildTrains() {
  const out = [];
  const mk = (no, name, type, dep, speed, days, cls, route) => {
    const [h, m] = dep.split(':').map(Number);
    let t = h * 60 + m;
    const stops = [];
    route.forEach(([code, km], i) => {
      if (i > 0) {
        t += Math.round(((km - route[i - 1][1]) / speed) * 60);
        t = Math.ceil(t / 5) * 5;
      }
      const arr = i === 0 ? null : t;
      const dp = i === route.length - 1 ? null : i === 0 ? t : t + 5;
      stops.push({ code, km, arr, dep: dp, day: Math.floor((i === 0 ? t : arr) / 1440) });
      if (i > 0 && i < route.length - 1) t += 5;
    });
    out.push({ no, name, type, days, cls, stops, speed });
  };
  for (const d of TRAIN_DEFS) {
    mk(d.no, d.name, d.type, d.dep, d.speed, d.days, d.cls, d.route);
    const tot = d.route[d.route.length - 1][1];
    mk(
      d.rno,
      d.rname,
      d.type,
      d.rdep,
      d.speed,
      d.days,
      d.cls,
      [...d.route].reverse().map(([c, k]) => [c, tot - k]),
    );
  }
  return out;
}
export const TRAINS = buildTrains();
export const TRAIN_BY_NO = Object.fromEntries(TRAINS.map((t) => [t.no, t]));

/** Stations that can be reached from this one without changing trains. */
export const directFrom = (code) =>
  new Set(
    TRAINS.flatMap((t) => {
      const i = t.stops.findIndex((s) => s.code === code);
      return i < 0 ? [] : t.stops.slice(i + 1).map((s) => s.code);
    }),
  );

/** Does the train start its run on this date? */
export const runsOn = (train, runDate) => train.days[weekday(runDate)] === '1';

/** A passenger name needs at least two letters, in any script. */
export const validName = (name) => (String(name).match(/\p{L}/gu) ?? []).length >= 2;
/** Youngest age accepted by the Senior Citizen quota. */
export const seniorAge = (gender) => (gender === 'F' ? 45 : 60);

/** Seats per coach and the repeating berth pattern of each class. */
const LAYOUTS = {
  '1A': { seats: 24, pattern: ['LB', 'UB', 'LB', 'UB'] },
  '2A': { seats: 48, pattern: ['LB', 'UB', 'LB', 'UB', 'SL', 'SU'] },
  '3A': { seats: 72, pattern: ['LB', 'MB', 'UB', 'LB', 'MB', 'UB', 'SL', 'SU'] },
  SL: { seats: 72, pattern: ['LB', 'MB', 'UB', 'LB', 'MB', 'UB', 'SL', 'SU'] },
  EC: { seats: 56, pattern: ['WS', 'AS', 'AS', 'WS'] },
  CC: { seats: 75, pattern: ['WS', 'MS', 'AS', 'AS', 'WS'] },
  '2S': { seats: 90, pattern: ['WS', 'MS', 'AS', 'AS', 'MS', 'WS'] },
};
const layoutCache = new Map();

/** All seats of a class: {seats: [{id, coach, no, berth}], byId, pat} */
export function classSeats(cls) {
  if (!layoutCache.has(cls)) {
    const { pre, coaches } = CLASSES[cls];
    const { seats: perCoach, pattern } = LAYOUTS[cls];
    const seats = [];
    for (let c = 1; c <= coaches; c++) {
      for (let no = 1; no <= perCoach; no++) {
        const coach = pre + c;
        seats.push({ id: `${coach}-${no}`, coach, no, berth: pattern[(no - 1) % pattern.length] });
      }
    }
    layoutCache.set(cls, { seats, pat: pattern, byId: new Map(seats.map((s) => [s.id, s])) });
  }
  return layoutCache.get(cls);
}

/** Per-passenger fare breakdown in whole rupees. */
export function fareFor(train, cls, km, quota) {
  const c = CLASSES[cls];
  const minKm = cls === '2S' ? 50 : cls === 'SL' ? 200 : 300;
  const prem = ['RAJ', 'SHT', 'VB', 'DUR'].includes(train.type) ? 1.18 : 1;
  const base = Math.round(Math.max(km, minKm) * c.rate * prem);
  const reservation = c.res;
  const superfast = train.type === 'EXP' ? 0 : c.ac ? 45 : 30;
  const catering = ['RAJ', 'SHT', 'VB'].includes(train.type)
    ? km > 700
      ? cls === '1A' || cls === 'EC'
        ? 420
        : 340
      : cls === 'EC'
        ? 230
        : 180
    : 0;
  const tatkal =
    quota === 'TQ'
      ? Math.min(Math.max(Math.round(base * (c.ac ? 0.3 : 0.1)), c.ac ? 300 : 100), c.ac ? 500 : 200)
      : 0;
  const gst = c.ac ? Math.round((base + superfast + tatkal + reservation) * 0.05) : 0;
  const total = base + reservation + superfast + catering + tatkal + gst;
  return { base, reservation, superfast, catering, tatkal, gst, total };
}

/** Times, dates and distance for stops fromIdx -> toIdx of the run that leaves its origin on runDate. */
export function journeyDetails(train, fromIdx, toIdx, runDate) {
  const a = train.stops[fromIdx];
  const b = train.stops[toIdx];
  const origin = istMidnight(runDate);
  return {
    depMs: origin + a.dep * 60000,
    arrMs: origin + b.arr * 60000,
    km: b.km - a.km,
    durMin: b.arr - a.dep,
    date: addDays(runDate, Math.floor(a.dep / 1440)),
    arrDate: addDays(runDate, Math.floor(b.arr / 1440)),
    depT: hhmm(a.dep),
    arrT: hhmm(b.arr),
  };
}

/**
 * Locate a journey on a train. "date" is the date of departure from the boarding station, which
 * can be a day or more after the train left its origin.
 * @returns {{train, fromIdx, toIdx, runDate, runs: boolean, journey}|null} null if not on the route
 */
export function findRun(train, from, to, date) {
  const fromIdx = train.stops.findIndex((s) => s.code === from);
  const toIdx = train.stops.findIndex((s) => s.code === to);
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= toIdx) return null;
  const runDate = addDays(date, -Math.floor(train.stops[fromIdx].dep / 1440));
  return {
    train,
    fromIdx,
    toIdx,
    runDate,
    runs: runsOn(train, runDate),
    journey: journeyDetails(train, fromIdx, toIdx, runDate),
  };
}
