/* Places people look for in the station search, and the stations to walk from.
   To add one, add a line with its coordinates (these are from Wikidata). */

import { LATLON } from './system-map';
import type { Station } from './metro-data';

export interface Landmark {
  name: string;
  lat: number; lon: number;
  other: string;       // more words that find it
  /** The closest station's platform code, where a straight line gets it wrong (a river in between). */
  closest?: string;
}
const P = (name: string, lat: number, lon: number, other = '', closest?: string): Landmark =>
  ({ name, lat, lon, other, closest });

export const LANDMARKS: Landmark[] = [
  P('White House', 38.8978, -77.0367),
  P('US Capitol', 38.8897, -77.0092, 'Congress United States'),
  P('Supreme Court', 38.8905, -77.0045, 'SCOTUS'),
  P('Library of Congress', 38.8886, -77.0047, 'LOC'),
  P('National Archives', 38.8928, -77.0231, 'Constitution Declaration of Independence'),
  P('Washington Monument', 38.8895, -77.0352),
  P('Lincoln Memorial', 38.8893, -77.0501, 'Reflecting Pool', 'C04'),
  P('Jefferson Memorial', 38.8814, -77.0367),
  P('Martin Luther King Jr. Memorial', 38.8861, -77.0442, 'MLK'),
  P('FDR Memorial', 38.8839, -77.0444, 'Franklin Roosevelt'),
  P('World War II Memorial', 38.8894, -77.0406, 'WW2 WWII'),
  P('Vietnam Veterans Memorial', 38.8911, -77.0478, 'Vietnam Wall'),
  P('Korean War Memorial', 38.8878, -77.0472, 'Veterans', 'C04'),
  P('Marine Corps War Memorial', 38.8904, -77.0697, 'Iwo Jima'),
  P('Air Force Memorial', 38.8686, -77.0663),
  P('Pentagon 9/11 Memorial', 38.8709, -77.0587, '911 September 11'),
  P('Tomb of the Unknown Soldier', 38.8764, -77.0722, 'Arlington National Cemetery'),
  P('Tidal Basin', 38.8842, -77.0392, 'cherry blossoms'),
  P('National Mall', 38.8894, -77.0231),
  P('Air and Space Museum', 38.8883, -77.0200, 'Smithsonian NASM'),
  P('Natural History Museum', 38.8913, -77.0259, 'Smithsonian'),
  P('American History Museum', 38.8911, -77.0300, 'Smithsonian'),
  P('African American History Museum', 38.8911, -77.0328, 'Smithsonian NMAAHC Culture'),
  P('American Indian Museum', 38.8883, -77.0166, 'Smithsonian Native'),
  P('Smithsonian Castle', 38.8887, -77.0260),
  P('Hirshhorn Museum', 38.8882, -77.0230, 'Smithsonian Sculpture Garden'),
  P('National Gallery of Art', 38.8914, -77.0200, 'museum'),
  P('National Portrait Gallery', 38.8978, -77.0231, 'Smithsonian museum'),
  P('Renwick Gallery', 38.8991, -77.0390, 'Smithsonian museum'),
  P('National Museum of Asian Art', 38.8883, -77.0275, 'Smithsonian Freer Sackler'),
  P('Holocaust Museum', 38.8867, -77.0325, 'Memorial USHMM'),
  P('International Spy Museum', 38.8839, -77.0255),
  P('National Building Museum', 38.8975, -77.0181),
  P('National Postal Museum', 38.8981, -77.0083, 'Smithsonian'),
  P('Phillips Collection', 38.9114, -77.0468, 'museum art'),
  P('Planet Word', 38.9021, -77.0293, 'museum'),
  P('Museum of the Bible', 38.8847, -77.0169),
  P('Women in the Arts Museum', 38.9001, -77.0293, 'NMWA'),
  P('Anacostia Community Museum', 38.8569, -76.9769, 'Smithsonian'),
  P('National Zoo', 38.9294, -77.0497, 'Smithsonian pandas'),
  P('US Botanic Garden', 38.8880, -77.0130, 'Botanical'),
  P('Ford\'s Theatre', 38.8966, -77.0257, 'theater Lincoln'),
  P('Kennedy Center', 38.8958, -77.0555, 'opera theater JFK'),
  P('Capital One Arena', 38.8981, -77.0208, 'Capitals Wizards Verizon hockey basketball'),
  P('Nationals Park', 38.8725, -77.0078, 'Nats baseball stadium'),
  P('Audi Field', 38.8685, -77.0129, 'DC United Spirit soccer stadium'),
  P('CareFirst Arena', 38.8468, -76.9913, 'Mystics Entertainment Sports'),
  P('Northwest Stadium', 38.9078, -76.8644, 'Commanders FedEx Field football', 'G04'),
  P('Strathmore', 39.0317, -77.1030, 'Music Center concert'),
  P('The Anthem', 38.8801, -77.0260, 'concert'),
  P('9:30 Club', 38.9180, -77.0237, '930 concert'),
  P('Lincoln Theatre', 38.9169, -77.0294, 'theater'),
  P('Howard Theatre', 38.9154, -77.0211, 'theater'),
  P('Warner Theatre', 38.8963, -77.0292, 'theater'),
  P('National Theatre', 38.8963, -77.0305, 'theater'),
  P('Arena Stage', 38.8772, -77.0203, 'theater'),
  P('Folger Shakespeare Library', 38.8894, -77.0032, 'theater'),
  P('Convention Center', 38.9049, -77.0229, 'Washington'),
  P('Ronald Reagan Building', 38.8939, -77.0308, 'Trade Center'),
  P('The Wharf', 38.8794, -77.0247, 'waterfront District'),
  P('Georgetown', 38.9047, -77.0625),
  P('Georgetown University', 38.9072, -77.0728, 'Hoyas'),
  P('George Washington University', 38.9008, -77.0508, 'GWU GW'),
  P('American University', 38.9371, -77.0869, 'AU'),
  P('Howard University', 38.9217, -77.0200, 'HU'),
  P('Catholic University', 38.9336, -76.9986, 'CUA'),
  P('Gallaudet University', 38.9072, -76.9931),
  P('University of Maryland', 38.9881, -76.9425, 'UMD Terps'),
  P('National Cathedral', 38.9306, -77.0706, 'church'),
  P('Basilica of the National Shrine', 38.9333, -77.0006, 'Immaculate Conception church'),
  P('Union Market', 38.9086, -76.9974, 'food hall'),
  P('Lafayette Square', 38.8995, -77.0366, 'Park'),
  P('Meridian Hill Park', 38.9212, -77.0356, 'Malcolm X Park'),
  P('Adams Morgan', 38.9226, -77.0427, '18th street'),
  P('Chinatown', 38.8998, -77.0217, 'Friendship Archway'),
  P('CityCenterDC', 38.9001, -77.0260, 'shopping'),
  P('Franklin Park', 38.9019, -77.0308, 'Square'),
  P('Frederick Douglass House', 38.8633, -76.9853, 'Cedar Hill'),
  P('Old Town Alexandria', 38.8028, -77.0444),
  P('George Washington Masonic Memorial', 38.8075, -77.0660, 'Mason'),
  P('Torpedo Factory', 38.8047, -77.0397, 'Alexandria'),
  P('Fashion Centre at Pentagon City', 38.8632, -77.0607, 'mall shopping'),
  P('Tysons Corner Center', 38.9171, -77.2222, 'mall shopping'),
  P('Tysons Galleria', 38.9239, -77.2251, 'mall shopping'),
  P('Capital One Hall', 38.9253, -77.2108, 'concert theater'),
  P('Ballston Quarter', 38.8793, -77.1110, 'mall shopping'),
  P('Westfield Wheaton', 39.0365, -77.0553, 'mall shopping'),
  P('NIH', 38.9975, -77.1019, 'National Institutes of Health Clinical Center hospital'),
  P('Walter Reed Medical Center', 39.0019, -77.0936, 'hospital naval Bethesda'),
  P('GW Hospital', 38.9013, -77.0507, 'George Washington University'),
  P('Howard University Hospital', 38.9172, -77.0200),
  P('Georgetown University Hospital', 38.9117, -77.0756, 'MedStar'),
  P('Children\'s National Hospital', 38.9276, -77.0154, 'Childrens'),
  P('Washington Hospital Center', 38.9300, -77.0150, 'MedStar'),
  P('State Department', 38.8944, -77.0484, 'Department of State'),
  P('FBI Headquarters', 38.8953, -77.0250, 'Hoover'),
  P('Department of Justice', 38.8932, -77.0250, 'DOJ'),
  P('Treasury Department', 38.8975, -77.0343),
  P('Eisenhower Executive Office Building', 38.8976, -77.0391, 'EEOB'),
  P('Federal Reserve', 38.8928, -77.0458, 'Fed'),
  P('IMF', 38.8989, -77.0442, 'International Monetary Fund'),
  P('Patent and Trademark Office', 38.8015, -77.0638, 'USPTO'),
  P('NASA Headquarters', 38.8830, -77.0163),
  P('Bureau of Engraving and Printing', 38.8856, -77.0331, 'money'),
  P('MLK Library', 38.8986, -77.0247, 'DC Public Library'),
  P('Blair House', 38.8989, -77.0386),
  P('Washington Navy Yard', 38.8739, -76.9950, 'Navy Museum'),
  P('Congressional Cemetery', 38.8811, -76.9772),
  P('Kenilworth Aquatic Gardens', 38.9089, -76.9486, 'lotus'),
  P('Hillwood Estate', 38.9437, -77.0526, 'Museum Gardens'),
  P('AFI Silver Theatre', 38.9967, -77.0276, 'theater movies'),
];

export interface Walk { station: Station; min: number }

export const MAX_WALK_MIN = 10;
const MAX_STATIONS = 3;
// Walking time is an estimate: the straight line, plus 30% for following
// streets, at 80 metres a minute (4.8 km/h).
const DETOUR = 1.3, METRES_PER_MIN = 80;

function metres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180, R = 6_371_000;
  return R * Math.hypot((lat2 - lat1) * rad, (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad));
}

/** Stations within a 10-minute walk of a place, nearest first, up to three. If
    there are none, just the closest one. */
export function stationsNear(place: Landmark, stations: Station[]): Walk[] {
  const all = stations.map((station) => ({
    station,
    min: Math.max(1, Math.round(Math.min(...station.codes.filter((c) => c in LATLON)
      .map((c) => metres(place.lat, place.lon, ...LATLON[c]))) * DETOUR / METRES_PER_MIN)),
  })).filter((w) => Number.isFinite(w.min)).sort((a, b) => a.min - b.min);
  const near = all.filter((w) => w.min <= MAX_WALK_MIN).slice(0, MAX_STATIONS);
  if (near.length > 0) return near;
  return (place.closest ? all.filter((w) => w.station.codes.includes(place.closest!)) : all).slice(0, 1);
}
