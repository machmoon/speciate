// page.js: Gullwing Ferries' own page. The forms call the same desk the assistant's
// actions call (js/ferry.mjs), so both share one set of rules.
import { Ferry } from "./ferry.mjs";

const $ = (id) => document.getElementById(id);

function renderTimetable() {
  const body = $("timetable");
  body.replaceChildren();
  for (const s of Ferry.page.getState().sailings) {
    const row = document.createElement("tr");
    for (const v of [s.day[0].toUpperCase() + s.day.slice(1), `${s.depart} → ${s.arrive}`, s.price, s.seats_left, s.trip_id]) {
      const cell = document.createElement("td");
      cell.textContent = String(v);
      row.append(cell);
    }
    body.append(row);
  }
}

function book(event) {
  event.preventDefault();
  const day = $("book-day").value;
  const seats = Number($("book-seats").value);
  const trip = Ferry.page.checkTrip(day);
  const out = trip.ok ? Ferry.page.bookTrip(trip.trip_id, seats) : trip;
  $("book-result").textContent = out.ok ? `Booked ${out.seats} seat(s) on ${out.trip_id}: code ${out.booking}, ${out.total} paid on board.` : out.reason;
  renderTimetable();
}

renderTimetable();
$("book-form").addEventListener("submit", book);
// The assistant books through the same desk; keep the table current.
setInterval(renderTimetable, 1500);
