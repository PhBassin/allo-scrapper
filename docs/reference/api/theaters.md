# Theaters API

**Related:** [Authentication API](./auth.md) for authentication details

## Theaters

### List All Theaters

```http
GET /api/theaters
```

No authentication required.

**Response:**
```json
{
  "success": true,
  "data": [
    {
      "id": "W7504",
      "name": "Épée de Bois",
      "url": "https://www.allocine.fr/seance/salle_gen_csalle=W7504.html",
      "address": "100 Rue Mouffetard",
      "postal_code": "75005",
      "city": "Paris",
      "image_url": "https://..."
    }
  ]
}
```

**Example:**
```bash
curl http://localhost:3000/api/theaters
```

---

### Get Theater Details

```http
GET /api/theaters/:id
```

No authentication required.

**Parameters:**
- `id` (string): Theater ID (e.g., `W7504`)

**Response:**
```json
{
  "success": true,
  "data": {
    "showtimes": [
      {
        "id": "W7504_123456_2024-02-15_14:00_VF_2D",
        "date": "2024-02-15",
        "time": "14:00",
        "datetime_iso": "2024-02-15T14:00:00+01:00",
        "version": "VF",
        "format": "2D",
        "experiences": ["Dolby Atmos"],
        "movie": {
          "id": 123456,
          "title": "Movie Title",
          "original_title": "Original Title"
        }
      }
    ],
    "weekStart": "2024-02-12"
  }
}
```

**Example:**
```bash
curl "http://localhost:3000/api/theaters/W7504"
```

---

### Add Theater

```http
POST /api/theaters
```

🔒 **Requires authentication (admin role)**

This endpoint supports two modes:

#### Smart Add (Recommended)
Provide only a URL. The server reads the theater ID from it, adds the theater and queues a scrape that fills in the other details from AlloCiné:

**Body (JSON):**
```json
{
  "url": "https://www.allocine.fr/seance/salle_gen_csalle=C0072.html"
}
```

**Response (201 — created):**
```json
{
  "success": true,
  "data": {
    "id": "C0072",
    "name": "C0072",
    "url": "https://www.allocine.fr/seance/salle_gen_csalle=C0072.html"
  }
}
```

The response comes before the scrape: `name` is the theater ID for now, and the address is missing. Once the scrape is done, `GET /api/theaters` returns the real name and address.

#### Manual Add
Provide all theater details manually:

**Body (JSON):**
```json
{
  "id": "C0099",
  "name": "New Theater",
  "url": "https://www.allocine.fr/seance/salle_gen_csalle=C0099.html"
}
```

**Response (201 — created):**
```json
{
  "success": true,
  "data": {
    "id": "C0099",
    "name": "New Theater",
    "url": "https://www.allocine.fr/seance/salle_gen_csalle=C0099.html"
  }
}
```

**Error Responses:**
- `400` — Invalid AlloCiné URL (must be `https://www.allocine.fr/...`)
- `400` — Missing required fields for manual add (`id`, `name`, `url`)
- `409` — Theater with this ID already exists

**Example (Smart Add):**

Log in first: see [curl setup](./auth.md#curl-setup) for `cookies.txt` and `$CSRF`.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/theaters \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://www.allocine.fr/seance/salle_gen_csalle=C0072.html"}'
```

**Example (Manual Add):**

Log in first: see [curl setup](./auth.md#curl-setup) for `cookies.txt` and `$CSRF`.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/theaters \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"id":"C0099","name":"New Theater","url":"https://www.allocine.fr/seance/salle_gen_csalle=C0099.html"}'
```

---

### Update Theater

```http
PUT /api/theaters/:id
```

🔒 **Requires authentication (admin role)**

**Parameters:**
- `id` (string): Theater ID (e.g., `W7504`)

**Body (JSON):** At least one field required.
```json
{
  "name": "Updated Name",
  "url": "https://www.allocine.fr/seance/salle_gen_csalle=W7504.html",
  "address": "New Address",
  "postal_code": "75001",
  "city": "Paris"
}
```

**Response (200):**
```json
{
  "success": true,
  "data": {
    "id": "W7504",
    "name": "Updated Name",
    "url": "https://www.allocine.fr/seance/salle_gen_csalle=W7504.html",
    "address": "New Address",
    "postal_code": "75001",
    "city": "Paris"
  }
}
```

**Error Responses:**
- `400` — No fields provided
- `400` — Invalid AlloCiné URL (must be `https://www.allocine.fr/...`)
- `404` — Theater not found

**Example:**

Log in first: see [curl setup](./auth.md#curl-setup) for `cookies.txt` and `$CSRF`.

```bash
curl -b cookies.txt -X PUT http://localhost:3000/api/theaters/W7504 \
  -H "X-CSRF-Token: $CSRF" \
  -H "Content-Type: application/json" \
  -d '{"name":"Épée de Bois (updated)"}'
```

---

### Delete Theater

```http
DELETE /api/theaters/:id
```

🔒 **Requires authentication (admin role)**

Deletes the theater and cascades to all its showtimes and weekly programs.

**Parameters:**
- `id` (string): Theater ID (e.g., `W7504`)

**Response (204 No Content):**
(empty - no response body)

**Note:** A 204 status indicates successful deletion with no response body.

**Error Responses:**
- `404` — Theater not found

**Example:**

Log in first: see [curl setup](./auth.md#curl-setup) for `cookies.txt` and `$CSRF`.

```bash
curl -b cookies.txt -X DELETE http://localhost:3000/api/theaters/C0099 \
  -H "X-CSRF-Token: $CSRF"
```

---

**Last updated:** March 4, 2026

[← Back to API Reference](./README.md)
