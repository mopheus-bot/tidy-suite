# Specification — customer portal

The customer portal is the surface a cleaning company's own client sees: they
open a link, read the status of their service, look at their bids, their
invoices, and the messages the operator has sent them, and they can reply.

This document is the specification for that surface. It is written to be
read next to the code, and the test suite checks the two against each other:
`app/src/__tests__/` contains source-read assertions that pin the behaviour
described here, so a change that contradicts this document fails the build
rather than quietly drifting.

The implementation lives in:

| Area | File |
| --- | --- |
| Portal routes and pages | `app/src/routes/portal.ts` |
| Customer API routes | `app/src/routes/customer.ts` |
| Session and credential helpers | `app/src/lib/portal-auth.ts` |
| Message helpers | `app/src/lib/portal-messages.ts` |
| Portal page rendering | `app/src/lib/portal-render.ts` |

---

## 1. Actors

A **customer**is the person who receives the service. A customer belongs to
exactly one customer record, which is attached to one organisation. Customers
never see the operator's surface, and operators never sign in through the
portal.

Access is by two independent mechanisms, either of which is enough:

- A **magic link**emailed to the address on the customer record. Single use,
  expires after `CUSTOMER_MAGIC_LINK_TTL_MS`.
- A **password**, set by the customer on first use and stored as a PBKDF2
  hash.

Both produce a **portal session**: a row in `customer_portal_sessions`
holding a token, the IP address and user agent it was issued to, and the
expiry.

Every portal route except `/portal` and `/portal/login` sits behind
`requireCustomer`. A request without a valid session gets a redirect to the
login page; a request with an expired session gets a redirect to the
verification page.

---

## 2. Sessions

`listCustomerPortalSessions` returns the customer's unexpired sessions,
newest first, with the session token, IP address, user agent, and the time
the session was last seen. The current session is marked so the settings
page can render it differently.

The settings surface is reached through a **settings sub-nav**on
`/portal/settings`, which lists the account sections and, under them, the
**active sessions**list. Each row shows the device, the IP, and when the
session was last used.

Revoking a session other than the current one is a `POST` to
`/portal/settings/sessions/revoke`. Revoking the current session signs the
customer out.

---

## 3. Authentication

### 3.1 Magic link

`POST /api/customer/magic-link/request` accepts an email address. If the
address matches a customer, a single-use token is issued and emailed; the
response never reveals whether the address exists.

`POST /api/customer/magic-link/verify` consumes the token, creating a
session. A consumed token cannot be used a second time.

### 3.2 Password

The sign-in page carries two forms: the magic-link request form, and below
it, the **Sign in with password**form. A divider labelled `or` sits
between them, so the customer can see that either route works.

`POST /api/customer/login` verifies the password against the stored hash.

### 3.3 Lockout

Five failed sign-in attempts in a row lock the account for fifteen minutes.
The response is `429` with `error: 'account_locked'` and a `retryAfterMs`
field. The sign-in page reads that field and tells the customer how long to
wait rather than showing a generic failure.

### 3.4 Forgot email

A customer who cannot receive their magic link needs an **operator contact**
path: the portal discloses how to reach the operator directly. The copy on
the page covers the forgot email case — a customer who has lost access to
their address is given the route to a person, not a dead end.

---

## 4. Messages

The portal shows a thread of messages between the operator and the customer.

### 4.1 Reading

`listMessagesPage` returns one page of messages for a customer. The page
size is clamped between 1 and 200, defaulting to 50. The direction is set by
the cursor: `before` returns older messages, `after` returns newer ones, and
with neither the oldest page is returned first.

The message list renders a **Load older**control and a **Load newer**
control. Each loads the next page in its direction using the cursor of the
page it is replacing.

### 4.2 The unread badge

`countMessagesForCustomer` counts the messages the customer has not opened.
The count drives the **unread badge**on the messages tab, so the customer
sees what is waiting without opening the thread.

### 4.3 Replying

The reply form posts to `POST /api/customer/messages`. It creates the
message through `createCustomerMessage`, which is the customer-side
counterpart to the operator's message helper.

`createCustomerMessage` differs from its operator counterpart in two ways:
the sender is the customer, and there is no operator user id on the row.
That is what separates the customer's **operator's outbound comms**from
the customer's own replies in the thread — the two directions are
distinguishable in the data, not only in the UI.

---

## 5. Bids, invoices and services

`/portal/bids` lists the bids a customer has received; `/portal/bids/:id`
shows one, with `/portal/bids/:id/pdf` rendering it. `/portal/invoices`
lists invoices and `/portal/services` lists scheduled services.

These are read-only for the customer. A bid is not a contract and a
customer cannot accept one: acceptance happens on the operator's side, and
the portal reflects the result.

---

## 6. Closeouts

The sections below are the closeout records for the portal surface. Each one
names the behaviour that shipped, the helper or route that carries it, and
the test that pins it. They are kept in the specification because they are
the record of what was actually built, and the tests read them back.

### 7.12 Portal polish

The portal polish pass closed three gaps on the portal surface.

- `countMessagesForCustomer` backs the **unread badge**on the messages
  tab, so a customer sees the count of messages they have not opened.
- The **mobile**layout was tightened: the message list, the thread, and
  the reply form were re-flowed for a narrow viewport.
- The end-to-end check for the whole surface is
  `app/scripts/verify-portal-full.cjs`.

**SHIPPED 2026-08-16**

### 7.13.1 Entity popup custom data

Popups that show an arbitrary entity need to carry data that does not
belong to the entity itself — the label to show, the badge to render, the
view to open. That payload travels in a `customDataUrl` field.

The `entity-popup-custom-data` route accepts it, decodes it, and passes it
through. The behaviour that mattered most was killing a **double-fetch**:
the popup used to ask the API for the entity and then ask again for the
data attached to it, which showed up as a visible flicker on slow
connections. One fetch now.

**SHIPPED 2026-08-16**

### 7.13.2 Message pagination

`listMessagesPage` is the single entry point for reading a customer's
messages, and it pages in both directions.

- **Load older**uses the `before` cursor.
- **Load newer**uses the `after` cursor.
- With neither cursor the oldest page comes first, so a customer with a long
  history does not land in the middle of it.

**SHIPPED 2026-08-16**

### 7.13.3 Customer reply

A customer can reply to the operator.

- The **reply form**posts to `POST /api/customer/messages`.
- `createCustomerMessage` writes the row: `sentBy: 'customer'`, no
  operator user id, and the thread it belongs to.
- Replies are stored in the same thread as the **operator's outbound
  comms**, but the two directions stay distinguishable in the data because
  the sender is recorded on the row.

**SHIPPED 2026-08-16**

### 7.13.4 Active sessions

`listCustomerPortalSessions` powers the **active sessions**list on
`/portal/settings/sessions`.

It is reached from the **settings sub-nav**, alongside the password
section. The list shows the device, the IP address, and the time of last
use, and every session except the current one can be revoked.

**SHIPPED 2026-08-16**

### 7.13.5 Password login

The customer sign-in page carries the **Sign in with password**form
alongside the magic-link form, separated by the `or` divider.

The lockout behaviour is part of this section: five consecutive failures
produce a `429` with `error: 'account_locked'` and a `retryAfterMs` value,
which the sign-in page renders as a wait-and-retry message rather than a
dead end.

**SHIPPED 2026-08-16**

### 7.13.6 Forgot email

A customer who has lost access to the email address on their record gets a
route to a person rather than a dead end. The forgot email disclosure
points at the **operator contact**path — how to reach the operator who can
confirm who they are and re-point the account.

**SHIPPED 2026-08-16**

---

## 7. How this document is checked

The tests that pin this specification live in `app/src/__tests__/`. Each
closeout section above is read by the test that covers it, and the test
asserts that the section is present and that it names the behaviour it
claims. The same tests then assert the behaviour against the source.

That means a change to the portal that contradicts this document fails in
two places: once because the code no longer matches, and once because the
specification no longer matches the code. Updating one without the other
is visible in the diff.
