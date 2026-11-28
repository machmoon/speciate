// ferry.mjs: Gullwing Ferries' timetable and booking rules. Plain data and logic, no page,
// so the page, its assistant's actions, the action bridge and Node tools all use one copy.

/**
 * The ferry desk: one sailing per day between Port Ansel and Skerra Isle.
 */
export class FerryDesk {
  static ROUTE = "Port Ansel → Skerra Isle";

  static TIMETABLE = [
    { trip_id: "GW-FRI-0900", day: "friday", depart: "09:00", arrive: "09:55", price: "$36.00", seats: 40 },
    { trip_id: "GW-SAT-0900", day: "saturday", depart: "09:00", arrive: "09:55", price: "$38.50", seats: 40 },
    { trip_id: "GW-SUN-1000", day: "sunday", depart: "10:00", arrive: "10:55", price: "$38.50", seats: 40 },
  ];

  static DAYS = FerryDesk.TIMETABLE.map((t) => t.day);

  static FACTS = {
    phone: "+44 1632 960 418",
    bikes: "Bikes travel free; dogs on a lead are welcome on deck.",
    notSupported: "Vehicles, freight, season tickets, refunds online and changes to a booking.",
  };

  /**
   * :param seatsLeft: optional {trip_id: seats left}, for a page that has already sold seats.
   */
  constructor(seatsLeft = { "GW-SAT-0900": 6 }) {
    this.left = Object.fromEntries(FerryDesk.TIMETABLE.map((t) => [t.trip_id, seatsLeft[t.trip_id] ?? t.seats]));
    this.bookings = [];
  }

  /**
   * The timetable with seats left, the latest booking and the site's facts.
   */
  getState() {
    return {
      route: FerryDesk.ROUTE,
      sailings: FerryDesk.TIMETABLE.map((t) => ({ ...this.trip(t), seats_left: this.left[t.trip_id] })),
      latestBooking: this.bookings.at(-1) || null,
      facts: FerryDesk.FACTS,
    };
  }

  trip(t) {
    return { trip_id: t.trip_id, day: t.day, depart: t.depart, arrive: t.arrive, price: t.price };
  }

  /**
   * The sailing on a day, with seats left and the price per seat.
   */
  checkTrip(day) {
    const t = FerryDesk.TIMETABLE.find((x) => x.day === String(day || "").trim().toLowerCase());
    if (!t) return { ok: false, reason: `There is no ferry on "${day}". Gullwing sails on ${FerryDesk.DAYS.join(", ")}.` };
    return { ok: true, ...this.trip(t), seats_left: this.left[t.trip_id] };
  }

  /**
   * The read-only check that book_trip runs first, and the dialog shows.
   */
  checkBooking(tripId, seats) {
    const t = FerryDesk.TIMETABLE.find((x) => x.trip_id === tripId);
    if (!t) return { ok: false, reason: `Unknown trip ${tripId}. Check the day first to get its trip id.` };
    if (!Number.isInteger(seats) || seats < 1 || seats > 9) return { ok: false, reason: "Book between 1 and 9 seats." };
    if (seats > this.left[tripId]) return { ok: false, reason: `Only ${this.left[tripId]} seats are left on ${tripId}.` };
    const cents = Math.round(Number(t.price.slice(1)) * 100) * seats;
    return { ok: true, ...this.trip(t), seats, total: `$${(cents / 100).toFixed(2)}` };
  }

  /**
   * Book seats. Pay on board, so nothing is charged here.
   */
  bookTrip(tripId, seats) {
    const check = this.checkBooking(tripId, seats);
    if (!check.ok) return check;
    this.left[tripId] -= seats;
    const booking = { ok: true, booking: `GW-${tripId.slice(3, 6)}-${String(4100 + this.bookings.length * 37).padStart(4, "0")}`, ...check, pay: "Pay on board, card or cash." };
    this.bookings.push(booking);
    return booking;
  }
}

/**
 * The page's desk. site-actions.js and the page import this one instance.
 */
export class Ferry {
  static page = new FerryDesk();
}
