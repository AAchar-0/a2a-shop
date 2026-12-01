# A2A Shop

An online shop with M-Pesa payments, a customer side, an admin side and a main-admin side.

## What it does
- Customers search by word or category, view up to 10 photos per item, pay with M-Pesa, and chat with the shop.
- A paid item's photos are blurred on the server and marked **OUT OF STOCK**, with "Request a similar product". After 3 days it leaves the shop.
- Admins manage items, photos, orders and chats, several at once. Only the main admin manages categories.
- Admins can add a button to any item, with their own words and link (for example "View live website"). Customers see it only when a link is set.
- The main admin approves, suspends and removes admins, and sees an activity log.
- Only a payment confirmed by Safaricom can mark an order paid.
- Light theme by default, dark theme optional.
- Main admin gives each admin roles (items, chats, delivery, payments) and reviews their performance
- Shopping cart, delivery location confirmed before payment, and online or physical delivery per item
- An AI shop assistant (Groq) that can only read public items

## Built with
Node.js 22, Express 5, PostgreSQL 16, plain HTML, CSS and JavaScript (no build step).

---
Created by Anade A'Acharo · [Portfolio](https://aachar-0.github.io/) · [Source code](https://github.com/AAchar-0/a2a-shop) · MIT License
