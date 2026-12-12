const express = require('express');
const { createRoomController } = require('../controllers/roomController');

const createRoomRoutes = (deps) => {
  const router = express.Router();
  const { createRoom, checkRoom, getRoom } = createRoomController(deps);

  // POST /api/rooms/create — create a new room, returns { code }
  router.post('/create', createRoom);

  // GET /api/rooms/check/:code — does the room exist, and is there space?
  router.get('/check/:code', checkRoom);

  // GET /api/rooms/:code — public room summary
  router.get('/:code', getRoom);

  return router;
};

module.exports = { createRoomRoutes };
