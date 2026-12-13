# Teleclone

A full-stack real-time messaging starter built with React, Vite, Express, Socket.IO and PostgreSQL. Includes account registration/login, private conversations, persistent messages, typing indicators, and WebRTC video-call signaling.

## Run locally

1. Install Node.js 20+ and PostgreSQL.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` and a long random `JWT_SECRET`.
3. Run `npm install` then `npm run dev`.
4. Open http://localhost:5173.

The API runs on port 10000 by default. The database tables are created automatically at startup.

## Deploy on Render

1. Push this repository to GitHub.
2. In Render, choose **New → Blueprint** and select this repository. Render reads `render.yaml` to create the web service and PostgreSQL database.
3. Wait for the build and deploy to finish, then open the generated `onrender.com` URL.
4. If you use a different service name/domain, update `CLIENT_ORIGIN` in the Render service environment to that exact origin and redeploy.

## Notes

- Keep `JWT_SECRET` private. Render generates one through the Blueprint.
- WebRTC calls require HTTPS in production and browser permission for camera/microphone.
- This is an initial MVP: group chat/channel management, file uploads, message search, read receipts, TURN relay configuration, and robust multi-user call rooms are not implemented yet. For reliable calls across restrictive networks, configure a TURN server.
- Use a persistent/paid Render web service for always-on realtime use; free instances may sleep.
