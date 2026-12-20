// Domain types for Razai. Everything here is shelter-level or bundle-level:
// we never store anything about the people who receive the blankets.

export const ITEMS = ['BLANKET', 'JACKET_ADULT', 'JACKET_CHILD', 'THERMAL'] as const;
export type Item = (typeof ITEMS)[number];

export const ITEM_LABEL: Record<Item, string> = {
  BLANKET: 'Blankets',
  JACKET_ADULT: 'Adult jackets',
  JACKET_CHILD: "Children's jackets",
  THERMAL: 'Thermals',
};

/**
 * Bundle lifecycle.
 *   AVAILABLE  -> RESERVED (claim, 20 min hold)
 *   RESERVED   -> AVAILABLE (hold expired or released)
 *   RESERVED   -> IN_TRANSIT (QR scanned at pickup)
 *   IN_TRANSIT -> VERIFIED (volunteer enters the caretaker's one-time code)
 *   IN_TRANSIT -> HANDED_OVER (no code available; caretaker confirms later)
 *   HANDED_OVER -> VERIFIED (caretaker confirms in their portal)
 * Only VERIFIED counts as impact.
 */
export const BUNDLE_STATES = ['AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'HANDED_OVER', 'VERIFIED'] as const;
export type BundleState = (typeof BUNDLE_STATES)[number];

export interface Shelter {
  id: string;
  driveId: string;
  name: string;
  area: string;
  lat: number;
  lng: number;
  capacity: number;
  /** People staying tonight, as reported by the caretaker. Aggregate only. */
  occupancy: number;
  hasChildren: boolean;
  hasElderly: boolean;
  seeded: boolean;
}

export interface Need {
  shelterId: string;
  item: Item;
  /** What the shelter asked for, in items. */
  requested: number;
  /** Items in bundles reserved, in transit or handed over towards this shelter. */
  pledged: number;
  /** Items verified as received. */
  received: number;
  /** requested - pledged - received. Kept as its own attribute so DynamoDB can guard it. Negative = over-pledged. */
  remaining: number;
  /** When a caretaker last confirmed this need was still accurate. */
  confirmedAt: string;
  updatedAt: string;
  version: number;
}

export interface CollectionPoint {
  id: string;
  driveId: string;
  name: string;
  lat: number;
  lng: number;
  seeded: boolean;
}

export interface Volunteer {
  id: string;
  driveId: string;
  name: string;
  activeBundleId?: string;
  /** False once the volunteer says they can't ride now. Missing means available. */
  available?: boolean;
  availableChangedAt?: string;
  seeded: boolean;
}

export interface Bundle {
  id: string;
  driveId: string;
  pointId: string;
  item: Item;
  qty: number;
  state: BundleState;
  holderId?: string;
  shelterId?: string;
  holdExpiresAt?: string;
  /** Set once the holder has been told their hold is about to end. */
  holdWarnedAt?: string;
  reservedAt?: string;
  pickedUpAt?: string;
  /** Pickup time + estimated ride + 20 min. Past this, the coordinator is asked to check on the volunteer. */
  expectedBy?: string;
  handedOverAt?: string;
  verifiedAt?: string;
  codeHash?: string;
  codeSalt?: string;
  codeAttempts?: number;
  donorEmail?: string;
  /** Latest seal of the bundle's chain of custody (see custody.ts). */
  seal?: string;
  createdAt: string;
  version: number;
  seeded: boolean;
}

export type EventType =
  | 'BUNDLE_LOGGED'
  | 'CLAIMED'
  | 'HOLD_EXPIRED'
  | 'RELEASED'
  | 'PICKED_UP'
  | 'HANDED_OVER'
  | 'VERIFIED'
  | 'NEED_SET'
  | 'NEED_RECONFIRMED'
  | 'REDIRECT_SUGGESTED'
  | 'REDIRECT_ACCEPTED'
  | 'REDIRECT_DECLINED';

export interface LedgerEvent {
  id: string;
  driveId: string;
  type: EventType;
  at: string;
  actor: string;
  bundleId?: string;
  shelterId?: string;
  item?: Item;
  qty?: number;
  detail?: string;
  /** Custody steps only: the seal before this step, and this step's own. */
  prev?: string;
  seal?: string;
}

export interface Incoming {
  shelterId: string;
  bundleId: string;
  item: Item;
  qty: number;
  volunteerId: string;
  volunteerName: string;
  /** Plain one-time code, readable only by this shelter's caretaker. */
  code: string;
  state: BundleState;
  createdAt: string;
  /** Set at pickup: when the volunteer should arrive, from the road-distance estimate at scooter speed. */
  etaAt?: string;
}

export interface RedirectSuggestion {
  volunteerId: string;
  bundleId: string;
  fromShelterId: string;
  toShelterId: string;
  reason: string;
  extraKm: number;
  createdAt: string;
  status: 'OPEN' | 'ACCEPTED' | 'DECLINED';
}

export interface DriveTotals {
  driveId: string;
  /** Items logged at intake, by item. Written only by intake, so it is an independent check on bundle states. */
  donated: Partial<Record<Item, number>>;
}

export interface Snapshot {
  driveId: string;
  shelters: Shelter[];
  needs: Need[];
  points: CollectionPoint[];
  volunteers: Volunteer[];
  bundles: Bundle[];
  suggestions: RedirectSuggestion[];
  totals: DriveTotals;
  takenAt: string;
}

export type Role = 'coordinator' | 'volunteer' | 'caretaker';

/** Who a signed-in account is in this drive. Stored by the coordinator; never set by the user themselves. */
export interface Profile {
  userId: string;
  role: Role;
  name: string;
  /** Caretakers only: the one shelter they speak for. */
  shelterId?: string;
  /** A shared demo account (the judge pass). It only ever opens the demo drive. */
  demo?: boolean;
}

/** Bundles a donor handed in together. The code is the only way to look it up; nothing about the donor is kept here. */
export interface Donation {
  code: string;
  driveId: string;
  pointId: string;
  bundleIds: string[];
  createdAt: string;
  seeded: boolean;
}

/** Where a donor's bundle is, in words a donor needs. No volunteer, caretaker or donor names. */
export type DonationStage = 'AT_DESK' | 'CLAIMED' | 'ON_THE_WAY' | 'HANDED_OVER' | 'DELIVERED';

export interface DonationView {
  code: string;
  loggedAt: string;
  point: string;
  seeded: boolean;
  bundles: {
    id: string;
    item: Item;
    qty: number;
    stage: DonationStage;
    /** Shown once a volunteer has claimed it for a shelter. */
    shelter?: string;
    pickedUpAt?: string;
    deliveredAt?: string;
    /** Whether the bundle's chain of custody checks out, step by step. */
    custody: { steps: number; intact: boolean; seal?: string; unsealed?: boolean };
    /** The sealed steps themselves, so the donor's own phone can recompute every seal. Account ids, never names. */
    chain?: PublicChainStep[];
    /** The hashes from this bundle's latest seal up to the drive root. */
    proof?: { side: 'L' | 'R'; hash: string }[];
  }[];
  /** One SHA-256 root over every sealed bundle in the drive, as it stands now. */
  root?: { root: string; bundles: number };
}

export interface PublicChainStep {
  type: EventType;
  at: string;
  actor: string;
  bundleId?: string;
  shelterId?: string;
  item?: Item;
  qty?: number;
  detail?: string;
  prev: string;
  seal: string;
}

/** Result of checking one bundle's chain of custody (see custody.ts). */
export interface CustodyCheck {
  bundleId: string;
  /** Sealed steps found on the chain, oldest first. */
  steps: number;
  intact: boolean;
  /** The bundle was logged before seals existed; nothing to check. */
  unsealed?: boolean;
  /** What failed, in words, when intact is false. */
  problem?: string;
  /** When the step that no longer matches its seal happened. */
  brokenAt?: string;
  /** First 12 characters of the latest seal, for showing. */
  seal?: string;
}

/**
 * The public end-of-night page: what reached each shelter and whether it got there before the cold did.
 * Totals and times only. No volunteer, caretaker, donor or resident appears in it.
 */
export interface NightReport {
  generatedAt: string;
  /** True when any of it is demo data. */
  seeded: boolean;
  totals: { donated: number; verified: number; onTheWay: number; atDesks: number };
  needs: { met: number; total: number };
  /** Items confirmed before each shelter's coldest hour, over all shelters with a forecast. */
  beforeColdest: { items: number; of: number };
  custody: { bundles: number; steps: number; broken: number; unsealed: number; root?: string };
  shelters: {
    id: string;
    name: string;
    area: string;
    asked: number;
    received: number;
    onTheWay: number;
    /** Confirmed deliveries, as times and sizes only. */
    deliveries: { at: string; qty: number }[];
    forecast?: { source: 'open-meteo' | 'seeded'; coldestC: number; coldestAt: string; hours: { at: string; tempC: number }[] };
    beforeColdest?: number;
  }[];
}
