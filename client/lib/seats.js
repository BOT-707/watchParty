// People in a room are known by their seat. Each seat has a muted color, used as a
// small dot next to its name in the people list, chat and call.
export const ROOM_SIZE = 6;

const SEAT_COLORS = ['#e0a458', '#7fb3d5', '#8fc49a', '#d68fa8', '#b5a3e0', '#d9c36b'];

export const seatColor = (seat) => SEAT_COLORS[(Math.max(1, seat) - 1) % SEAT_COLORS.length];

export const seatName = (seat) => (seat ? `Seat ${seat}` : 'Someone');
