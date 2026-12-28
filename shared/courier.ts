// ---------- Delivery couriers: what MAAI says to them, and when ----------

/** Delivery couriers: what MAAI says to them, and when. */
export interface CourierSettings {
  enabled: boolean;
  /** The short address sent first, to someone who looks like a courier. */
  shortAddress: string;
  /** The rest (floor, gate, landmark), sent once they say they have arrived. */
  fullDetails: string;
  /** Path of the photo of the door (inside the device bot's allowed folder), sent with the details. */
  doorPhotoPath: string;
}

/** What was last sent to a number that looked like a courier, so the limits hold across a restart. Times in ms. */
export interface CourierFlag {
  last: number;
  shortAt?: number;
  detailsAt?: number;
  paymentAt?: number;
}

export interface CourierLogEntry {
  at: string;
  phone: string;
  name: string;
  stage: 'short' | 'details' | 'payment' | 'ignored';
  note: string;
}
