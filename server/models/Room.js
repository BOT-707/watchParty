const mongoose = require('mongoose');

/**
 * A room only needs to exist and to know when it was last used.
 * Who is connected right now lives in memory (see store/presence.js);
 * userCount here is informational.
 */
const roomSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      match: /^\d{5}$/,
    },
    userCount: { type: Number, default: 0, min: 0, max: 6 },
    isActive: { type: Boolean, default: true },
    lastActivity: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

// MongoDB deletes a room document 24 hours after its last activity.
// Occupied rooms are touched regularly, so this only removes abandoned ones.
roomSchema.index({ lastActivity: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

module.exports = mongoose.models.Room || mongoose.model('Room', roomSchema);
