// Registers Gullwing Ferries' operations with the agent runtime.
// Only the names in agent-manifest.json "actions.agentTools" become website_<name> tools.
import { Ferry, FerryDesk } from "./js/ferry.mjs";

/**
 * The desk's operations as actions. Each wraps the method the page's own forms call.
 */
export class SiteActions {
  /**
   * :param actions: The runtime registry facade.
   * :param desk: The desk to act on; the page's own by default. Speciate passes a fresh one per run.
   */
  static registerActions(actions, desk = Ferry.page) {
    actions.register({
      name: "check_trip",
      description: "Look up the ferry on a day: its trip id, departure and arrival times, seats left and the price per seat. Changes nothing. Call it before answering about a sailing or booking one.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["day"],
        properties: { day: { type: "string", enum: FerryDesk.DAYS, description: "The day of the sailing." } },
      },
      execute: (args) => desk.checkTrip(args.day),
    });
    actions.register({
      name: "book_trip",
      description: "Book seats on a sailing, with a trip id from website_check_trip. The browser asks the visitor to confirm. Pay on board. Returns the booking code, or ok false with a reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["trip_id", "seats"],
        properties: {
          trip_id: { type: "string", enum: FerryDesk.TIMETABLE.map((t) => t.trip_id), description: "Trip id from website_check_trip." },
          seats: { type: "integer", minimum: 1, maximum: 9, description: "How many seats." },
        },
      },
      execute: (args) => desk.bookTrip(args.trip_id, args.seats),
    });
  }
}

export const registerActions = (actions) => SiteActions.registerActions(actions);
