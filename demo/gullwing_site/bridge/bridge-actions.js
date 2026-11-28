// The read Gullwing Ferries shares with other agent sites, through its action bridge.
// The timetable, times and prices are what the public page shows, so every site may read
// them. Bookings are never shared: they happen on Gullwing's own page.
import { FerryDesk } from "../js/ferry.mjs";

class BridgeActions {
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register({
      name: "check_trip",
      description: "Look up the ferry on a day: its trip id, departure and arrival times, seats left and the price per seat. Changes nothing. Booking is done on the Gullwing Ferries page.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["day"],
        properties: { day: { type: "string", enum: FerryDesk.DAYS, description: "The day of the sailing." } },
      },
      // A fresh desk, as a fresh page shows it: no visitor's bookings.
      execute: (args) => new FerryDesk().checkTrip(args.day),
    });
  }
}

export const registerActions = BridgeActions.registerActions;
