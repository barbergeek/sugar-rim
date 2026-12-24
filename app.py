import os
import json
import re
import base64
import io
import math
import random
import socket
import secrets
import tempfile
import threading
import logging
import ipaddress
from datetime import datetime, timedelta, timezone
from functools import wraps
from urllib.parse import urlparse
from flask import (Flask, Response, jsonify, request, render_template, session, redirect,
                   send_from_directory)
import requests as http
from dotenv import dotenv_values, set_key
from PIL import Image, ImageChops, ImageDraw, ImageFilter

import abv
import batch
import menu
import menu_suggest
import scrapers
from scrapers.draft2 import from_draft2, to_draft2
from scrapers.match import rank as rank_ingredients
from scrapers.fetch import fetch_html, FetchBlocked, FetchError, UrlNotAllowed
from scrapers.fetch import _get as fetch_get

ENV_PATH = os.path.join(os.path.dirname(__file__), ".env")


def _load_env(path):
    # Like load_dotenv(), but a blank env var (docker-compose's ${VAR:-} passes
    # unset vars as "") counts as unset, so it can't shadow values saved in .env.
    for key, val in dotenv_values(path).items():
        if val is not None and not os.environ.get(key):
            os.environ[key] = val


_load_env(ENV_PATH)

# Persist secret key in .env so sessions survive server restarts
_secret = os.getenv("SECRET_KEY")
if not _secret:
    _secret = secrets.token_hex(32)
    if not os.path.exists(ENV_PATH):
        open(ENV_PATH, "w").close()
    set_key(ENV_PATH, "SECRET_KEY", _secret, follow_symlinks=True)
    os.environ["SECRET_KEY"] = _secret

APP_VERSION = "1.25.0"

app = Flask(__name__)
app.secret_key = _secret
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=30)
# Cookie hardening. Secure is on by default (prod is HTTPS via Cloudflare);
# set SESSION_COOKIE_SECURE=0 for plain-HTTP local dev (see run.sh).
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.getenv("SESSION_COOKIE_SECURE", "1") not in ("0", "false", "False"),
)


def _logged_in():
    return "ba_token" in session


def _configured():
    return bool(os.getenv("BA_API_URL"))


# Shown when a wrong Bar Assistant URL blocks login: the URL can't be changed
# from the UI without logging in (that would let anyone repoint it), so say how.
URL_FIX_HINT = ("If the Bar Assistant URL is wrong, set BA_API_URL in sugar-rim's .env "
                "(/config/.env in Docker) and restart sugar-rim.")


def _is_public_http_url(url):
    """True only for http(s) URLs that resolve to a public IP — blocks SSRF to
    loopback/private/link-local hosts (e.g. internal docker services, the LAN)."""
    try:
        p = urlparse(url)
    except Exception:
        return False
    if p.scheme not in ("http", "https") or not p.hostname:
        return False
    try:
        infos = socket.getaddrinfo(p.hostname, p.port or (443 if p.scheme == "https" else 80))
    except Exception:
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError:
            return False
        if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
                or ip.is_multicast or ip.is_unspecified):
            return False
    return True


@app.after_request
def _security_headers(resp):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    # The UI relies on inline handlers/styles, so script/style keep 'unsafe-inline';
    # connect-src is still locked down (limits where injected JS could exfiltrate to)
    # and frame-ancestors/object-src/base-uri are hardened.
    resp.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://static.cloudflareinsights.com; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data:; "
        "connect-src 'self' http://localhost:8765 http://127.0.0.1:8765 https://cloudflareinsights.com; "
        "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
    )
    return resp


def _asset_url(path):
    """Return a static URL with an mtime-based cache-buster."""
    abs_path = os.path.join(app.static_folder, path)
    try:
        ts = int(os.path.getmtime(abs_path))
    except OSError:
        ts = 0
    return f"/static/{path}?v={ts}"


app.jinja_env.globals["asset_url"] = _asset_url


def ba_headers():
    """Headers with bar ID — for bar-scoped endpoints."""
    token  = session.get("ba_token")
    bar_id = os.getenv("BA_BAR_ID", "")
    h = {"Accept": "application/json", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    if bar_id:
        h["Bar-Assistant-Bar-Id"] = bar_id
    return h


def auth_headers():
    """Auth-only headers — no bar ID. For endpoints addressed by URL parameter."""
    token = session.get("ba_token")
    h = {"Accept": "application/json", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


def ba_url(path):
    base = os.getenv("BA_API_URL", "").rstrip("/")
    if base and not base.endswith("/api"):
        base += "/api"
    return f"{base}/{path.lstrip('/')}"


def proxy(method, path, bar_ctx=True, **kwargs):
    url  = ba_url(path)
    hdrs = ba_headers() if bar_ctx else auth_headers()
    try:
        resp = http.request(method, url, headers=hdrs, timeout=15, **kwargs)
        try:
            data = resp.json()
        except Exception:
            data = {"error": resp.text}
        return jsonify(data), resp.status_code
    except http.exceptions.ConnectionError:
        return jsonify({"error": "Cannot reach Bar Assistant API. Check your API URL in Settings."}), 502
    except Exception as e:
        return jsonify({"error": str(e)}), 500


def bar_id_or_err():
    bid = os.getenv("BA_BAR_ID", "")
    if not bid:
        return None, (jsonify({"error": "No bar selected. Go to Settings and set an active bar."}), 400)
    return bid, None


# ── Frontend ──────────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/kiosk")
def kiosk():
    return render_template("kiosk.html")


@app.route("/favicon.ico")
def favicon():
    return app.send_static_file("favicon.ico")


# ── Settings ──────────────────────────────────────────────────────────────────

@app.route("/config", methods=["GET"])
def get_config():
    return jsonify({
        "api_url":      os.getenv("BA_API_URL", ""),
        "bar_id":       os.getenv("BA_BAR_ID", ""),
        "is_logged_in": "ba_token" in session,
        "app_version":  APP_VERSION,
        "ai_prompt_ingredient": os.getenv("AI_PROMPT_INGREDIENT", ""),
        "ai_prompt_cocktail":   os.getenv("AI_PROMPT_COCKTAIL", ""),
    })


# Every AI setting; only bar admins and moderators may change them.
AI_FIELDS = ("ai_provider", "ai_model", "ai_base_url", "ai_api_key",
             "ai_prompt_ingredient", "ai_prompt_cocktail",
             "typesafe_api_key", "typesafe_enabled", "menu_suggest_model")
AI_DENIED = "Only bar admins and moderators can change AI settings"
CONN_DENIED = "Only bar admins and moderators can change the Bar Assistant connection"


@app.route("/config", methods=["POST"])
def set_config():
    # First-run setup (no API URL configured yet) may write unauthenticated so
    # the UI can bootstrap. Once configured, changing settings — which can
    # repoint the API URL and intercept credentials — requires a logged-in
    # session. (In prod BA_API_URL is seeded via env, so this is always gated.)
    if _configured() and not _logged_in():
        return jsonify({"error": "Log in to change server settings. " + URL_FIX_HINT}), 401
    body = request.get_json(force=True)
    if not _logged_in() and any(k in body for k in (*AI_FIELDS, "menu_page_seconds")):
        return jsonify({"error": "unauthorized"}), 401
    if _logged_in() and "menu_page_seconds" in body:
        denied = _menu_role_denied()
        if denied:
            return denied
    if _logged_in() and any(k in body for k in AI_FIELDS):
        denied = _menu_role_denied(AI_DENIED)
        if denied:
            return denied
    # The API URL/token decide where every user's login and token are sent, and
    # the bar is server-wide, so only admins/moderators of the current bar may
    # change them. Picking the first bar during setup (none set yet) stays open.
    if _logged_in() and ("api_url" in body or "api_token" in body
                         or ("bar_id" in body and os.getenv("BA_BAR_ID"))):
        denied = _menu_role_denied(CONN_DENIED)
        if denied:
            return denied
    if not os.path.exists(ENV_PATH):
        open(ENV_PATH, "w").close()
    if "api_url" in body:
        set_key(ENV_PATH, "BA_API_URL", body["api_url"], follow_symlinks=True)
        os.environ["BA_API_URL"] = body["api_url"]
    if "api_token" in body and body["api_token"]:
        set_key(ENV_PATH, "BA_API_TOKEN", body["api_token"], follow_symlinks=True)
        os.environ["BA_API_TOKEN"] = body["api_token"]
    if "bar_id" in body:
        set_key(ENV_PATH, "BA_BAR_ID", str(body["bar_id"]), follow_symlinks=True)
        os.environ["BA_BAR_ID"] = str(body["bar_id"])
    if ("ai_provider" in body and not body.get("ai_api_key")
            and str(body["ai_provider"] or "").strip() != os.getenv("AI_IMAGE_PROVIDER", "")):
        set_key(ENV_PATH, "AI_IMAGE_API_KEY", "", follow_symlinks=True)
        os.environ["AI_IMAGE_API_KEY"] = ""
    for field, env in (("ai_provider", "AI_IMAGE_PROVIDER"), ("ai_model", "AI_IMAGE_MODEL"),
                       ("ai_base_url", "AI_IMAGE_BASE_URL")):
        if field in body:
            val = str(body[field] or "").strip()
            set_key(ENV_PATH, env, val, follow_symlinks=True)
            os.environ[env] = val
    for kind in ("ingredient", "cocktail"):
        field = f"ai_prompt_{kind}"
        if field in body:  # one line keeps .env simple; empty = default
            val = " ".join(str(body[field] or "").split())
            set_key(ENV_PATH, f"AI_PROMPT_{kind.upper()}", val, follow_symlinks=True)
            os.environ[f"AI_PROMPT_{kind.upper()}"] = val
    if body.get("ai_api_key"):  # write-only; blank keeps the existing key
        set_key(ENV_PATH, "AI_IMAGE_API_KEY", body["ai_api_key"], follow_symlinks=True)
        os.environ["AI_IMAGE_API_KEY"] = body["ai_api_key"]
    if body.get("typesafe_api_key"):  # write-only, for holiday menu suggestions
        key = str(body["typesafe_api_key"]).strip()
        set_key(ENV_PATH, "TYPESAFE_API_KEY", key, follow_symlinks=True)
        os.environ["TYPESAFE_API_KEY"] = key
    if "typesafe_enabled" in body:  # off = keep the key but use the chat model
        val = "1" if body["typesafe_enabled"] else "0"
        set_key(ENV_PATH, "TYPESAFE_ENABLED", val, follow_symlinks=True)
        os.environ["TYPESAFE_ENABLED"] = val
    if "menu_page_seconds" in body:  # how fast the TV menu board flips pages
        val = str(menu.page_seconds(body["menu_page_seconds"]))
        set_key(ENV_PATH, "MENU_PAGE_SECONDS", val, follow_symlinks=True)
        os.environ["MENU_PAGE_SECONDS"] = val
    if "menu_suggest_model" in body:  # chat model for suggestions; blank = provider default
        val = str(body["menu_suggest_model"] or "").strip()
        set_key(ENV_PATH, "MENU_SUGGEST_MODEL", val, follow_symlinks=True)
        os.environ["MENU_SUGGEST_MODEL"] = val
    return jsonify({"ok": True})


# ── Auth ──────────────────────────────────────────────────────────────────────

@app.route("/api/auth/login", methods=["POST"])
def login():
    body = request.get_json(force=True)
    url = ba_url("/auth/login")
    try:
        resp = http.post(url, json=body, headers={"Accept": "application/json"}, timeout=15)
        data = resp.json()
        if resp.ok:
            session.permanent = True
            session["ba_token"] = data["data"]["token"]
            session.pop("ba_user_id", None)  # cleared so it's re-fetched fresh
            name = None
            try:  # best-effort: the greeting falls back to a generic name
                prof = http.get(ba_url("/profile"), headers=auth_headers(), timeout=10)
                if prof.ok:
                    pdata = prof.json().get("data") or {}
                    name = pdata.get("name")
                    if pdata.get("id"):
                        session["ba_user_id"] = pdata["id"]
            except Exception:
                pass
            return jsonify({"ok": True, "user": {"name": name}})
        return jsonify(data), resp.status_code
    # Before RequestException: requests' JSONDecodeError subclasses both.
    except ValueError:  # non-JSON reply: something answered, but it isn't Bar Assistant
        msg = f"{os.getenv('BA_API_URL')} didn't answer like Bar Assistant. {URL_FIX_HINT}"
        return jsonify({"error": msg}), 502
    except http.exceptions.RequestException:
        msg = f"Can't reach Bar Assistant at {os.getenv('BA_API_URL')}. {URL_FIX_HINT}"
        return jsonify({"error": msg}), 502
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/auth/logout", methods=["POST"])
def logout():
    session.pop("ba_token", None)
    session.pop("ba_user_id", None)
    return jsonify({"ok": True})


def get_user_id():
    if "ba_user_id" in session:
        return session["ba_user_id"]
    try:
        resp = http.get(ba_url("/profile"), headers=auth_headers(), timeout=10)
        if resp.ok:
            uid = resp.json().get("data", {}).get("id")
            if uid:
                session["ba_user_id"] = uid
                return uid
    except Exception:
        pass
    return None


# ── Users ─────────────────────────────────────────────────────────────────────

@app.route("/api/users", methods=["GET", "POST"])
def users():
    if request.method == "POST":
        return proxy("POST", "/users", json=request.get_json(force=True))
    return proxy("GET", "/users")


@app.route("/api/users/<uid>", methods=["GET", "PUT", "DELETE"])
def user(uid):
    if request.method == "PUT":
        return proxy("PUT", f"/users/{uid}", json=request.get_json(force=True))
    if request.method == "DELETE":
        return proxy("DELETE", f"/users/{uid}")
    return proxy("GET", f"/users/{uid}")

@app.route("/api/bars")
def bars():
    return proxy("GET", "/bars", bar_ctx=False)


@app.route("/api/bars/<bar_id>/stats")
def bar_stats(bar_id):
    return proxy("GET", f"/bars/{bar_id}/stats", bar_ctx=False)


# ── Cocktails ─────────────────────────────────────────────────────────────────

def _has_ingredients(item, wanted):
    """Whether a listed cocktail uses every wanted ingredient (lowercase, partial names)."""
    # Use ingredients[].ingredient.name — short_ingredients is always null in list responses.
    names = [
        i["ingredient"]["name"].lower()
        for i in (item.get("ingredients") or [])
        if i.get("ingredient")
    ]
    return all(any(req in n for n in names) for req in wanted)


@app.route("/api/cocktails")
def cocktails():
    params = request.args.to_dict(flat=False)

    # Carry image + rating data in the list payload so the UI can render cards
    # without an extra detail fetch per cocktail (no N+1 on complete-set loads).
    params.setdefault("include", ["images,ratings"])
    ing_filter = [n.lower() for n in params.get("filter[ingredient_name][]", [])]

    # Union personal shelf (filter[on_shelf]) and bar stock (filter[bar_shelf]).
    # Fetch all results from both at once, merge, then self-paginate so meta is correct.
    if params.get("filter[on_shelf]") == ["true"]:
        per_page = int((params.get("per_page") or ["30"])[0])
        page     = int((params.get("page")     or ["1"])[0])
        base = {k: v for k, v in params.items()
                if k not in ("filter[on_shelf]", "page", "per_page")}
        hdrs = ba_headers()
        url  = ba_url("/cocktails")
        try:
            fetch = {**base, "per_page": 500, "page": 1}
            r1 = http.get(url, headers=hdrs, params={**fetch, "filter[on_shelf]": "true"}, timeout=15)
            r2 = http.get(url, headers=hdrs, params={**fetch, "filter[bar_shelf]": "true"}, timeout=15)
            d1 = r1.json() if r1.ok else {"data": [], "meta": {}}
            d2 = r2.json() if r2.ok else {"data": [], "meta": {}}
            seen, all_items = set(), []
            for item in (d1.get("data") or []) + (d2.get("data") or []):
                if item["id"] not in seen:
                    seen.add(item["id"])
                    all_items.append(item)

            # filter[bar_shelf] ignores filter[ingredient_name][], so post-filter the union.
            if ing_filter:
                all_items = [item for item in all_items if _has_ingredients(item, ing_filter)]
            total     = len(all_items)
            last_page = max(1, math.ceil(total / per_page))
            start     = (page - 1) * per_page
            result    = d1 if r1.ok else (d2 if r2.ok else {"data": [], "meta": {}})
            result["data"] = all_items[start:start + per_page]
            result.setdefault("meta", {}).update({
                "total":        total,
                "per_page":     per_page,
                "current_page": page,
                "last_page":    last_page,
                "from":         start + 1 if all_items else 0,
                "to":           start + len(result["data"]),
            })
            return jsonify(result), 200
        except http.exceptions.ConnectionError:
            return jsonify({"error": "Cannot reach Bar Assistant API."}), 502

    # BA matches any of several ingredient names; we want all of them. Fetch every
    # cocktail with the first one, keep those with the rest, then self-paginate.
    if len(ing_filter) > 1:
        per_page = int((params.get("per_page") or ["30"])[0])
        page     = int((params.get("page")     or ["1"])[0])
        fetch = {**params, "filter[ingredient_name][]": ing_filter[:1], "per_page": 500}
        items, ba_page, last = [], 1, 1
        try:
            while ba_page <= last:
                r = http.get(ba_url("/cocktails"), headers=ba_headers(),
                             params={**fetch, "page": ba_page}, timeout=15)
                if not r.ok:
                    return jsonify({"error": "Bar Assistant lookup failed"}), r.status_code
                payload = r.json()
                items += [c for c in payload.get("data") or [] if _has_ingredients(c, ing_filter)]
                last = (payload.get("meta") or {}).get("last_page") or 1
                ba_page += 1
        except http.exceptions.ConnectionError:
            return jsonify({"error": "Cannot reach Bar Assistant API."}), 502
        start = (page - 1) * per_page
        return jsonify({
            "data": items[start:start + per_page],
            "meta": {
                "total":        len(items),
                "per_page":     per_page,
                "current_page": page,
                "last_page":    max(1, math.ceil(len(items) / per_page)),
            },
        }), 200

    return proxy("GET", "/cocktails", params=params)


@app.route("/api/cocktails/<id_or_slug>")
def cocktail(id_or_slug):
    resp, status = proxy("GET", f"/cocktails/{id_or_slug}")
    data = resp.get_json(silent=True)
    if (
        200 <= status < 300
        and isinstance(data, dict)
        and isinstance(data.get("data"), dict)
    ):
        _apply_abv_estimates([data["data"]])
        data["data"]["batch"] = _batch_info(data["data"])
        return jsonify(data), status
    return resp, status


def _batch_info(cocktail):
    """{"setup": saved per-drink setup or None} for a batch recipe, else None."""
    try:
        setup = batch.load(ENV_PATH).get(str(cocktail.get("id")))
    except (OSError, ValueError) as e:
        app.logger.warning("Ignoring unreadable batch.json: %s", e)
        setup = None
    return {"setup": setup} if setup or menu.is_batch(cocktail) else None


@app.route("/api/cocktails/<int:cid>/batch", methods=["PUT"])
def save_batch_setup(cid):
    # BA's own lookup is the auth check: it needs a valid login that can see
    # this recipe.
    resp, status = proxy("GET", f"/cocktails/{cid}")
    if not 200 <= status < 300:
        return resp, status
    lines = resp.get_json()["data"].get("ingredients") or []
    try:
        setup = batch.clean(
            request.get_json(force=True, silent=True),
            {(line.get("ingredient") or {}).get("id") for line in lines} - {None},
        )
    except ValueError as e:
        return jsonify({"error": str(e)}), 422
    try:
        batch.save(ENV_PATH, cid, setup)
    except (OSError, ValueError):
        app.logger.exception("Could not save batch.json")
        return jsonify({"error": "Could not save the per-drink setup"}), 500
    return jsonify({"data": setup})


def _apply_abv_estimates(cocktails):
    """Replace BA's ABV with sugar-rim's estimate on batch cocktails (cups,
    quarts, ...) that BA can't compute. Strengths come from one BA lookup; if
    it fails the cocktails keep BA's value."""
    todo = [c for c in cocktails if abv.needs_estimate(c)]
    ids = set().union(*(abv.ingredient_ids(c) for c in todo))
    if not ids:
        return
    try:
        r = http.get(
            ba_url("/ingredients"),
            headers=ba_headers(),
            timeout=15,
            params={
                "filter[id]": ",".join(str(i) for i in sorted(ids)),
                "per_page": 100,
            },
        )
        if not r.ok:
            app.logger.warning(
                "ABV estimate: ingredient lookup failed (%s)", r.status_code
            )
            return
        strengths = {
            i["id"]: float(i.get("strength") or 0) for i in r.json().get("data") or []
        }
    except BA_ERRORS as e:
        app.logger.warning("ABV estimate: ingredient lookup failed (%s)", e)
        return
    for c in todo:
        value = abv.estimate(c, strengths)
        if value is not None:
            c["abv"] = value


@app.route("/api/cocktails", methods=["POST"])
def create_cocktail():
    return proxy("POST", "/cocktails", json=request.get_json(force=True))


@app.route("/api/cocktails/<cid>", methods=["PUT"])
def update_cocktail(cid):
    body = request.get_json(force=True)
    resp = proxy("PUT", f"/cocktails/{cid}", json=body)
    if 200 <= resp[1] < 300:
        try:
            _refresh_menu_photo(cid, body.get("images") if isinstance(body, dict) else None)
        except (*BA_ERRORS, OSError):
            app.logger.warning("Menu photo refresh failed for cocktail %s", cid, exc_info=True)
    return resp


@app.route("/api/cocktails/<cid>", methods=["DELETE"])
def delete_cocktail(cid):
    return proxy("DELETE", f"/cocktails/{cid}")


@app.route("/api/cocktails/<cid>/toggle-favorite", methods=["POST"])
def toggle_favorite(cid):
    return proxy("POST", f"/cocktails/{cid}/toggle-favorite")


@app.route("/api/cocktails/<cid>/ratings", methods=["POST"])
def rate_cocktail(cid):
    return proxy("POST", f"/cocktails/{cid}/ratings", json=request.get_json(force=True))


@app.route("/api/cocktails/<cid>/ratings", methods=["DELETE"])
def delete_rating(cid):
    return proxy("DELETE", f"/cocktails/{cid}/ratings")


@app.route("/api/cocktails/<cid>/similar")
def similar_cocktails(cid):
    return proxy("GET", f"/cocktails/{cid}/similar")


# ── Ingredients ───────────────────────────────────────────────────────────────

@app.route("/api/ingredients")
def ingredients():
    params = request.args.to_dict(flat=False)
    # Carry image data in the list payload so cards render without a detail fetch.
    params.setdefault("include", ["images"])
    return proxy("GET", "/ingredients", params=params)


@app.route("/api/ingredients/<id_or_slug>")
def ingredient(id_or_slug):
    return proxy("GET", f"/ingredients/{id_or_slug}")


@app.route("/api/ingredients", methods=["POST"])
def create_ingredient():
    return proxy("POST", "/ingredients", json=request.get_json(force=True))


@app.route("/api/ingredients/<iid>", methods=["PUT"])
def update_ingredient(iid):
    return proxy("PUT", f"/ingredients/{iid}", json=request.get_json(force=True))


@app.route("/api/ingredients/<iid>", methods=["DELETE"])
def delete_ingredient(iid):
    return proxy("DELETE", f"/ingredients/{iid}")


@app.route("/api/ingredients/<iid>/cocktails")
def ingredient_cocktails(iid):
    return proxy("GET", f"/ingredients/{iid}/cocktails")


# ── Utensils ──────────────────────────────────────────────────────────────────

@app.route("/api/utensils")
def utensils():
    return proxy("GET", "/utensils")


@app.route("/api/utensils/<uid>")
def utensil(uid):
    return proxy("GET", f"/utensils/{uid}")


# ── Collections ───────────────────────────────────────────────────────────────

@app.route("/api/collections")
def collections():
    return proxy("GET", "/collections")


@app.route("/api/collections/<cid>")
def collection(cid):
    return proxy("GET", f"/collections/{cid}")


# ── Holiday menu ──────────────────────────────────────────────────────────────
# Admins and moderators manage a menu list stored in sugar-rim and publish it;
# display devices and guests' phones read the published snapshot. See menu.py.

MENU_MAX = 12  # two full screens on the TV board (menu.PER_PAGE each)


BA_ERRORS = (http.exceptions.RequestException, ValueError, AttributeError, TypeError)


class MenuError(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


MENU_DENIED = "Only bar admins and moderators can manage the holiday menu"


def _menu_role_denied(message=MENU_DENIED):
    """None if the session user is an Admin (1) or Moderator (2) of the bar,
    else the error response (with message). Checked live on every call so role
    changes apply at once."""
    bid, err = bar_id_or_err()
    if err:
        return err
    try:
        r = http.get(ba_url(f"/bars/{bid}"), headers=auth_headers(), timeout=10)
        role = ((r.json().get("data") or {}).get("access") or {}).get("role_id") if r.ok else None
    except BA_ERRORS:
        role = None
    if role in (1, 2):
        return None
    return jsonify({"error": message}), 403


def _menu_list():
    """The stored menu {title, subtitle, cocktail_ids}. First run after the
    upgrade, seed it from the published snapshot (its slugs resolved to ids)."""
    directory = menu.menu_dir(ENV_PATH)
    stored = menu.load_list(directory)
    if stored is not None:
        return stored
    snap = menu.load(directory)
    if not snap:
        return {"title": "Menu", "subtitle": "", "theme": "classic", "cocktail_ids": []}
    ids = []
    for c in snap.get("cocktails", []):
        r = http.get(ba_url(f"/cocktails/{c['slug']}"), headers=ba_headers(), timeout=10)
        if r.status_code == 404:
            continue
        if not r.ok:
            raise MenuError("Bar Assistant cocktail lookup failed", 502)
        cid = (r.json().get("data") or {}).get("id")
        if isinstance(cid, int) and cid not in ids:
            ids.append(cid)
    seeded = {"title": snap.get("title") or "Menu",
              "subtitle": snap.get("subtitle") or "",
              "theme": menu.theme(snap.get("theme"))["id"], "cocktail_ids": ids}
    menu.save_list(directory, seeded)
    return seeded


def _menu_cocktails(ids, include=None):
    """The listed cocktails in list order; ones BA no longer returns are left
    out. A failed lookup raises: reading it as "empty" would wipe the list."""
    if not ids:
        return []
    params = {"filter[id]": ",".join(str(i) for i in ids), "per_page": 100}
    if include:
        params["include"] = include
    r = http.get(ba_url("/cocktails"), headers=ba_headers(), timeout=15, params=params)
    if not r.ok:
        raise MenuError("Bar Assistant cocktail lookup failed", 502)
    by_id = {c["id"]: c for c in r.json().get("data") or []}
    return [by_id[i] for i in ids if i in by_id]


def _menu_state():
    directory = menu.menu_dir(ENV_PATH)
    snap = menu.load(directory)
    out = {"published": None, "url": None, "menu": None,
           "page_seconds": menu.page_seconds(os.getenv("MENU_PAGE_SECONDS")),
           "max_drinks": MENU_MAX, "per_page": menu.PER_PAGE}
    if snap:
        out["published"] = {k: snap.get(k) for k in ("title", "published_at")}
        out["published"]["count"] = len(snap.get("cocktails", []))
        out["url"] = f"{snap['public_base']}/menu"
    stored = _menu_list()
    drinks = [{"id": c["id"], "name": c.get("name") or ""}
              for c in _menu_cocktails(stored["cocktail_ids"])]
    out["themes"] = [{"id": k, "name": v["name"], "group": v["group"]}
                     for k, v in menu.THEMES.items()]
    out["menu"] = {"title": stored["title"], "subtitle": stored["subtitle"],
                   "theme": menu.theme(stored.get("theme"))["id"],
                   "drinks": drinks, "cocktail_ids": [d["id"] for d in drinks]}
    engine = _suggest_engine()
    out["suggest"] = {"ready": bool(engine), "engine": engine[0] if engine else None}
    return out


def _typesafe_enabled():
    """The TypeSafe switch; on unless turned off (so an existing key keeps working)."""
    return os.getenv("TYPESAFE_ENABLED", "1") != "0"


def _suggest_engine():
    """(label, judge_fn) for menu suggestions, or None. TypeSafe when its key
    is set and it's switched on; otherwise the AI provider's chat model."""
    key = os.getenv("TYPESAFE_API_KEY", "")
    if key and _typesafe_enabled():
        return "TypeSafe Jev", lambda occasion, pool, on_answers=None: menu_suggest.judge(
            key, occasion, pool, on_answers)
    provider = os.getenv("AI_IMAGE_PROVIDER", "")
    ai_key = os.getenv("AI_IMAGE_API_KEY", "")
    base = (os.getenv("AI_IMAGE_BASE_URL", "") if provider == "compatible"
            else menu_suggest.LLM_BASE_URLS.get(provider, ""))
    model = (os.getenv("MENU_SUGGEST_MODEL", "")
             or menu_suggest.LLM_DEFAULT_MODELS.get(provider, ""))
    if not base or not model or (provider != "compatible" and not ai_key):
        return None
    name = {"openai": "OpenAI", "gemini": "Gemini"}.get(provider, "AI provider")
    llm = {"base_url": base, "api_key": ai_key, "model": model, "label": f"{name} {model}"}
    return llm["label"], lambda occasion, pool, on_answers=None: menu_suggest.judge_llm(
        llm, occasion, pool, on_answers)


def _public_base(body):
    base = str(body.get("public_base") or "").rstrip("/")
    if urlparse(base).scheme not in ("http", "https") or not urlparse(base).netloc:
        raise MenuError("public_base must be an http(s) URL")
    return base


def _menu_photo(img):
    """The photo at full size: the TV board fills the screen with it, and BA's
    thumbnail (about 400px) blurs. BA's web server hands out originals under
    /uploads with no login; fall back to the thumbnail if that fails."""
    base = os.getenv("BA_API_URL", "").rstrip("/").removesuffix("/api")
    if img.get("file_path"):
        try:
            r = http.get(f"{base}/uploads/{img['file_path'].lstrip('/')}", timeout=30)
            if r.ok and r.content:
                return r.content
        except http.exceptions.RequestException:
            pass
    r = http.get(ba_url(f"/images/{img['id']}/thumb"), headers=auth_headers(), timeout=15)
    return r.content if r.ok and r.content else None


def _publish(base):
    """Copy the menu list's cocktails and photos into the public snapshot."""
    directory = menu.menu_dir(ENV_PATH)
    stored = _menu_list()
    raw = _menu_cocktails(stored["cocktail_ids"],
                          include="images,glass,method,ingredients.ingredient")
    if not raw:
        raise MenuError("The menu has no cocktails")
    if len(raw) > MENU_MAX:
        raise MenuError(f"A menu holds at most {MENU_MAX} cocktails; "
                        f"that menu has {len(raw)}")
    _apply_abv_estimates(raw)
    os.makedirs(directory, exist_ok=True)
    cocktails = []
    for c in raw:
        slim = menu.slim_cocktail(c)
        img = (c.get("images") or [None])[0]
        content = _menu_photo(img) if img and img.get("id") else None
        if content:
            slim["image"] = menu.image_name(slim["slug"])
            slim["image_v"] = menu.image_version(content)
            with open(os.path.join(directory, slim["image"]), "wb") as f:
                f.write(content)
        cocktails.append(slim)
    menu.save(directory, {
        "title": stored["title"] or "Menu",
        "subtitle": (stored["subtitle"] or "").strip(),
        "theme": menu.theme(stored.get("theme"))["id"],
        "public_base": base,
        "published_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "cocktails": cocktails,
    })


def _refresh_menu_photo(cid, image_ids=None):
    """After a cocktail save, re-copy its photo into the published snapshot
    (if it is on it). Only the photo changes; everything else waits for a
    republish. A failed download keeps the old photo. image_ids is the saved
    body's list: BA keeps the old image attached until the SPA deletes it, so
    the photo is the first id saved, not BA's first image."""
    directory = menu.menu_dir(ENV_PATH)
    if not menu.load(directory):
        return
    r = http.get(ba_url(f"/cocktails/{cid}"), headers=ba_headers(), timeout=15,
                 params={"include": "images"})
    if not r.ok:
        app.logger.warning("Menu photo refresh: cocktail %s lookup failed (%s)",
                           cid, r.status_code)
        return
    c = r.json().get("data") or {}
    slug = c.get("slug")
    if not menu.find(menu.load(directory), slug):
        return
    images = c.get("images") or []
    img = images[0] if images else None
    if isinstance(image_ids, list) and image_ids:
        img = next((i for i in images if str(i.get("id")) == str(image_ids[0])), img)
    content = None
    if img and img.get("id"):
        content = _menu_photo(img)
        if not content:
            app.logger.warning("Menu photo refresh: cocktail %s photo download failed", cid)
            return
    # No network from here on, so a publish finishing meanwhile isn't overwritten.
    snap = menu.load(directory)
    entry = menu.find(snap, slug)
    if not entry:
        return
    if content:
        entry["image"] = menu.image_name(entry["slug"])
        entry["image_v"] = menu.image_version(content)
        path = os.path.join(directory, entry["image"])
        with open(path + ".tmp", "wb") as f:
            f.write(content)
        os.replace(path + ".tmp", path)
    else:
        entry["image"] = None
        entry.pop("image_v", None)
    menu.save(directory, snap)


def _menu_route(fn):
    """Admins and moderators only, with MenuError and Bar Assistant failures as JSON errors."""
    @wraps(fn)
    def wrapper(*a, **kw):
        if not _logged_in():
            return jsonify({"error": "unauthorized"}), 401
        denied = _menu_role_denied()
        if denied:
            return denied
        try:
            return fn(request.get_json(silent=True) or {}, *a, **kw)
        except MenuError as e:
            return jsonify({"error": str(e)}), e.status
        except BA_ERRORS as e:
            return jsonify({"error": str(e)}), 502
    return wrapper


def _int_field(body, name):
    v = body.get(name)
    if not isinstance(v, int) or isinstance(v, bool):
        raise MenuError(f"{name} must be a number")
    return v


@app.route("/api/menu")
@_menu_route
def menu_status(body):
    return jsonify(_menu_state())


@app.route("/api/menu/drinks")
def menu_drinks():
    """The saved menu list's drinks (full cocktails, in menu order) for the
    kiosk Menu tab; every drink edit republishes them to the board. Any
    logged-in user may read it: the kiosk's user may be a plain member, and
    the board already shows these drinks publicly."""
    if not _logged_in():
        return jsonify({"error": "unauthorized"}), 401
    try:
        stored = _menu_list()
        return jsonify({"title": stored["title"],
                        "data": _menu_cocktails(stored["cocktail_ids"], include="images,ratings")})
    except MenuError as e:
        return jsonify({"error": str(e)}), e.status
    except BA_ERRORS as e:
        return jsonify({"error": str(e)}), 502


@app.route("/api/menu/ingredients")
@_menu_route
def menu_ingredients(body):
    """Every ingredient the saved menu's drinks use, with BA's shelf judgment.
    Read from each drink's detail: only it carries the variant, substitute and
    complex-ingredient flags. A drink deleted in BA is skipped."""
    cocktails = []
    for cid in _menu_list()["cocktail_ids"]:
        r = http.get(ba_url(f"/cocktails/{cid}"), headers=ba_headers(), timeout=15)
        if r.status_code == 404:
            continue
        if not r.ok:
            raise MenuError("Bar Assistant cocktail lookup failed", 502)
        cocktails.append(r.json().get("data") or {})
    return jsonify({"rows": menu.ingredient_checklist(cocktails), "drinks": len(cocktails)})


@app.route("/api/menu/title", methods=["POST"])
@_menu_route
def menu_set_title(body):
    """Rename the menu (title, subtitle and board theme)."""
    title = str(body.get("title") or "").strip()
    if not title:
        raise MenuError("The menu needs a title")
    stored = _menu_list()
    theme_id = body.get("theme")
    if theme_id is None:
        theme_id = menu.theme(stored.get("theme"))["id"]
    elif not isinstance(theme_id, str) or theme_id not in menu.THEMES:
        raise MenuError("Unknown theme")
    # Resolving first drops cocktails deleted in BA from the saved list.
    ids = [c["id"] for c in _menu_cocktails(stored["cocktail_ids"])]
    menu.save_list(menu.menu_dir(ENV_PATH), {
        **stored, "cocktail_ids": ids, "title": title,
        "subtitle": str(body.get("subtitle") or "").strip(), "theme": theme_id})
    return jsonify(_menu_state())


@app.route("/api/menu/publish", methods=["POST"])
@_menu_route
def menu_publish(body):
    _publish(_public_base(body))
    return jsonify(_menu_state())


@app.route("/api/menu/cocktails", methods=["POST"])
@_menu_route
def menu_toggle_cocktail(body):
    """Put a cocktail on (or take it off) the menu, then republish."""
    cocktail_id = _int_field(body, "cocktail_id")
    on = body.get("on") is True
    base = _public_base(body)
    # Resolving first drops cocktails deleted in BA from the saved list.
    ids = [c["id"] for c in _menu_cocktails(_menu_list()["cocktail_ids"])]
    if on and cocktail_id not in ids:
        if len(ids) >= MENU_MAX:
            raise MenuError(f"The menu already has {MENU_MAX} drinks; take one off first")
        ids.append(cocktail_id)
    elif not on:
        ids = [i for i in ids if i != cocktail_id]
    return jsonify(_save_and_publish(ids, base))


def _save_and_publish(ids, base):
    """Make the menu list hold exactly ids, then republish the board."""
    directory = menu.menu_dir(ENV_PATH)
    menu.save_list(directory, {**_menu_list(), "cocktail_ids": ids})
    out = {}
    if ids:
        try:
            _publish(base)
        except MenuError as e:
            out["publish_error"] = str(e)
    else:
        out["publish_error"] = "The menu is empty, so the board still shows the last one published"
    return {**_menu_state(), **out}


@app.route("/api/menu/cocktails/set", methods=["POST"])
@_menu_route
def menu_set_cocktails(body):
    """Replace the menu's drinks (an approved suggestion), then republish."""
    ids = body.get("cocktail_ids")
    if (not isinstance(ids, list) or not 1 <= len(ids) <= MENU_MAX
            or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids)):
        raise MenuError(f"cocktail_ids must be 1 to {MENU_MAX} numbers")
    base = _public_base(body)
    return jsonify(_save_and_publish(list(dict.fromkeys(ids)), base))


def _ba_all(path, headers, params=None):
    """Every page of a Bar Assistant list endpoint."""
    items, page = [], 1
    while True:
        r = http.get(ba_url(path), headers=headers, timeout=20,
                     params={**(params or {}), "per_page": 500, "page": page})
        if not r.ok:
            raise MenuError("Bar Assistant lookup failed", 502)
        payload = r.json()
        items += payload.get("data") or []
        if page >= ((payload.get("meta") or {}).get("last_page") or 1):
            return items
        page += 1


SUGGEST_CACHE_KEYS = 20  # most recently used theme + engine pairs kept
_suggest_cache_lock = threading.Lock()  # one read-modify-write at a time


def _suggest_cache_path():
    return os.path.join(menu.menu_dir(ENV_PATH), "suggest-cache.json")


def _load_suggest_cache():
    """{key: {"occasion", "drinks"}}, least recently used first; {} if missing or bad."""
    try:
        with open(_suggest_cache_path()) as f:
            data = json.load(f)
        if isinstance(data, dict):
            return data
        app.logger.warning("Ignoring suggestion cache: not a JSON object")
    except FileNotFoundError:
        pass
    except (OSError, ValueError) as e:
        app.logger.warning("Ignoring unreadable suggestion cache: %s", e)
    return {}


def _stored_drinks(entry):
    drinks = entry.get("drinks") if isinstance(entry, dict) else None
    return dict(drinks) if isinstance(drinks, dict) else {}


def _save_suggest_cache(key, entry):
    """Replace one key (re-read first, so a concurrent run's key survives),
    keep the most recently used, and write atomically. entry may be a function
    of the key's current entry, called under the lock."""
    with _suggest_cache_lock:
        data = _load_suggest_cache()
        prev = data.pop(key, None)
        data[key] = entry(prev) if callable(entry) else entry
        data = dict(list(data.items())[-SUGGEST_CACHE_KEYS:])
        path = _suggest_cache_path()
        os.makedirs(os.path.dirname(path), exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".tmp")
        try:
            with os.fdopen(fd, "w") as f:
                json.dump(data, f)
            os.replace(tmp, path)
        except BaseException:
            os.remove(tmp)
            raise


@app.route("/api/menu/suggest/pick", methods=["POST"])
@_menu_route
def menu_suggest_repick(body):
    """Pick again from drinks already judged (as the suggestion stream sent
    them), with a new random draw; nothing is asked of the model."""
    drinks = body.get("drinks")
    if not isinstance(drinks, list) or not all(isinstance(d, dict) for d in drinks):
        raise MenuError("drinks must be a list of judged drinks")
    try:
        picks, _, unfilled = menu_suggest.pick(drinks, rng=random.Random())
    except (KeyError, TypeError, ValueError):
        raise MenuError("drinks must be a list of judged drinks")
    return jsonify({"picks": [{"id": p["id"], "role": p["role"]} for p in picks],
                    "unfilled": unfilled})


@app.route("/api/menu/suggest", methods=["POST"])
@_menu_route
def menu_suggest_route(body):
    """Ask a model about every nearly-makeable drink; code picks a menu to approve.
    Streams newline-delimited JSON events (see menu_suggest.suggest_stream) so
    the page can fill in as drinks are judged; an "error" event ends a failed
    run. A client that disconnects stops the questions."""
    engine = _suggest_engine()
    if not engine:
        raise MenuError("Menu suggestions need an AI provider and chat model. "
                        "Set them up in Manage → AI")
    occasion = " ".join(str(body.get("occasion") or "").split())[:120]
    if not occasion:
        raise MenuError("Say what the occasion is, e.g. Thanksgiving dinner")
    bid, err = bar_id_or_err()
    if err:
        return err
    shelf = {i.get("id") for i in _ba_all(f"/bars/{bid}/ingredients", auth_headers())}
    cocktails = _ba_all("/cocktails", ba_headers(),
                        {"include": "ingredients.ingredient,glass,method"})
    # Stored answers are per bar and theme, not per wording. TypeSafe's label
    # doesn't name its pinned model, and a compatible provider's doesn't name
    # its server, so add them.
    ident = engine[0]
    if ident.startswith("TypeSafe"):
        ident += f" {menu_suggest.MODEL}"
    elif os.getenv("AI_IMAGE_PROVIDER", "") == "compatible":
        ident += f" @ {os.getenv('AI_IMAGE_BASE_URL', '')}"
    key = menu_suggest.cache_key(bid, menu.theme(body.get("theme"))["id"], ident)
    fresh = bool(body.get("fresh"))
    before = _load_suggest_cache().get(key)
    old_occasion = before.get("occasion") if isinstance(before, dict) else None
    drinks = {} if fresh else _stored_drinks(before)
    originals = dict(drinks)  # to tell newly judged entries from reused ones
    stream = menu_suggest.suggest_stream(engine[1], occasion, cocktails, shelf, drinks)
    reused = [0]
    library = {str(c.get("id")) for c in cocktails}

    def merged(prev):
        """The entry to save. A fresh run (maybe cancelled) lays its answers
        over the older ones instead of dropping those it didn't reach; this
        run's judgments go last. The occasion named is the stored one only
        while answers reused from it outnumber the new ones."""
        out = drinks
        if fresh:
            out = {k: v for k, v in _stored_drinks(prev).items()
                   if k in library and k not in drinks}
            out.update(drinks)
        new = sum(1 for k, v in drinks.items() if originals.get(k) is not v)
        label = old_occasion if old_occasion and reused[0] > new else occasion
        return {"occasion": label, "drinks": out}

    def events():
        try:
            for ev in stream:
                if ev["type"] == "start":
                    ev["engine"] = engine[0]
                    reused[0] = ev["cached"]
                    if ev["cached"] and old_occasion and old_occasion != occasion:
                        ev["cached_occasion"] = old_occasion
                yield json.dumps(ev) + "\n"
        except menu_suggest.SuggestError as e:
            yield json.dumps({"type": "error", "error": str(e)}) + "\n"
        except Exception:
            app.logger.exception("Menu suggestion failed")
            yield json.dumps({"type": "error", "error": "Suggestion failed; try again"}) + "\n"
        finally:
            stream.close()
            # Partial runs count: whatever was judged is kept for next time.
            try:
                _save_suggest_cache(key, merged)
            except Exception:
                app.logger.exception("Couldn't save menu suggestion answers")

    return Response(events(), mimetype="application/x-ndjson",
                    headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


def _menu_public(fn):
    """No login, snapshot-only: the published menu is public on purpose (one
    menu at a time, nothing else reachable). Old links' ?key= is ignored."""
    @wraps(fn)
    def wrapper(*a, **kw):
        resp = app.make_response(fn(menu.load(menu.menu_dir(ENV_PATH)), *a, **kw))
        resp.headers["Referrer-Policy"] = "no-referrer"
        resp.headers["X-Robots-Tag"] = "noindex, nofollow"
        resp.headers.setdefault("Cache-Control", "no-store")
        return resp
    return wrapper


@app.route("/menu")
@_menu_public
def menu_board(snap):
    return _render_board(snap)


def _render_board(snap):
    cards = [{**c, "tagline": menu.tagline(c), "ings": menu.key_ingredients(c),
              # Short /m/<n> links make coarser, easier-to-scan codes on a TV.
              "qr": menu.qr_svg(f"{snap['public_base']}/m/{n}")}
             for n, c in enumerate((snap or {}).get("cocktails", []), 1)]
    seconds = menu.page_seconds(request.args.get("seconds")
                                or os.getenv("MENU_PAGE_SECONDS"))
    return render_template("menu.html", snap=snap, pages=menu.board_pages(cards),
                           seconds=seconds, theme=menu.theme((snap or {}).get("theme")),
                           inset=menu.inset(request.args.get("inset")))


@app.route("/menu/preview")
def menu_preview():
    """The board as it would look with these drinks, title and theme, before
    anything is saved or published. Photos are Bar Assistant's thumbnails."""
    if not _logged_in():
        return "Sign in to preview the menu", 401
    denied = _menu_role_denied()
    if denied:
        return denied
    ids = [int(i) for i in request.args.get("ids", "").split(",") if i.strip().isdigit()]
    try:
        raw = _menu_cocktails(list(dict.fromkeys(ids))[:MENU_MAX],
                              include="images,glass,method,ingredients.ingredient")
    except (MenuError, *BA_ERRORS):
        return "Bar Assistant lookup failed", 502
    _apply_abv_estimates(raw)
    cocktails = []
    for c in raw:
        slim = menu.slim_cocktail(c)
        img = (c.get("images") or [None])[0]
        if img and img.get("id"):
            slim["image_url"] = f"/api/images/{img['id']}/thumb"
        cocktails.append(slim)
    resp = app.make_response(_render_board({
        "title": request.args.get("title", "").strip() or "Menu",
        "subtitle": request.args.get("subtitle", "").strip(),
        "theme": menu.theme(request.args.get("theme"))["id"],
        "public_base": request.host_url.rstrip("/"),
        "cocktails": cocktails,
    }))
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["X-Robots-Tag"] = "noindex, nofollow"
    return resp


@app.route("/m/<int:n>")
@_menu_public
def menu_qr(snap, n):
    """A board QR code: the n-th drink on the published menu (from 1)."""
    drinks = (snap or {}).get("cocktails", [])
    if not 1 <= n <= len(drinks):
        return "Not found", 404
    return redirect(f"/menu/r/{drinks[n - 1]['slug']}")


@app.route("/menu/r/<slug>")
@_menu_public
def menu_recipe(snap, slug):
    c = menu.find(snap, slug)
    if not c:
        return "Not found", 404
    return render_template("menu_recipe.html", c=c, title=snap["title"],
                           theme=menu.theme(snap.get("theme")))


@app.route("/menu/img/<slug>")
@_menu_public
def menu_image(snap, slug):
    c = menu.find(snap, slug)
    if not c or not c.get("image"):
        return "Not found", 404
    resp = send_from_directory(menu.menu_dir(ENV_PATH), c["image"], mimetype="image/jpeg")
    resp.headers["Cache-Control"] = "private, max-age=300"
    return resp


# ── Notes ─────────────────────────────────────────────────────────────────────

@app.route("/api/notes")
def notes():
    return proxy("GET", "/notes")


# ── Images ────────────────────────────────────────────────────────────────────

@app.route("/api/images/<iid>/thumb")
def image_thumb(iid):
    url = ba_url(f"/images/{iid}/thumb")
    try:
        resp = http.get(url, headers=auth_headers(), timeout=10)
        return resp.content, resp.status_code, {"Content-Type": resp.headers.get("Content-Type", "image/jpeg")}
    except Exception as e:
        return jsonify({"error": str(e)}), 502


@app.route("/api/images", methods=["POST"])
def upload_image():
    """Forward multipart image upload to BA. Omit Content-Type so requests sets the boundary."""
    hdrs = {k: v for k, v in ba_headers().items() if k != "Content-Type"}
    files = {key: (f.filename or "image.jpg", f.read(), f.content_type or "image/jpeg")
             for key, f in request.files.items()}
    try:
        resp = http.post(ba_url("/images"), headers=hdrs, files=files, data=request.form, timeout=30)
        return jsonify(resp.json()), resp.status_code
    except Exception as e:
        return jsonify({"error": str(e)}), 502


@app.route("/api/images/from-url", methods=["POST"])
def image_from_url():
    """Download an image from a URL and upload it to BA."""
    if not _logged_in():
        return jsonify({"error": "unauthorized"}), 401
    body = request.get_json(force=True) or {}
    src_url = body.get("url", "").strip()
    if not src_url:
        return jsonify({"error": "url required"}), 400
    if not _is_public_http_url(src_url):
        return jsonify({"error": "URL not allowed"}), 400
    try:
        # Manual redirects, each hop re-checked — a redirect can't reach the LAN.
        status, content, ct, _ = fetch_get(
            src_url, {"User-Agent": "Mozilla/5.0 (compatible; sugar-rim/1.0)"},
            _is_public_http_url)
        if status >= 300:
            return jsonify({"error": f"Image URL returned HTTP {status}"}), 502
        ct = (ct or "image/jpeg").split(";")[0].strip()
        if not ct.startswith("image/"):
            return jsonify({"error": f"URL did not return an image (got {ct})"}), 422
        # Derive a filename with extension from the URL or content-type
        fname = src_url.split("/")[-1].split("?")[0] or ""
        if "." not in fname:
            ext = ct.split("/")[-1].replace("jpeg", "jpg")
            fname = f"image.{ext}"
        hdrs = {k: v for k, v in ba_headers().items() if k != "Content-Type"}
        files = {"images[0][image]": (fname, content, ct)}
        resp = http.post(ba_url("/images"), headers=hdrs, files=files,
                         data={"images[0][sort]": "1"}, timeout=30)
        ba_data = resp.json()
        if not resp.ok:
            return jsonify({"error": ba_data.get("message", "Image upload failed")}), resp.status_code
        return jsonify(ba_data), resp.status_code
    except UrlNotAllowed:
        return jsonify({"error": "URL not allowed"}), 400
    except (FetchError, http.exceptions.RequestException) as e:
        return jsonify({"error": str(e)}), 502


@app.route("/api/images/<int:iid>", methods=["DELETE"])
def delete_image(iid):
    try:
        resp = http.delete(ba_url(f"/images/{iid}"), headers=ba_headers(), timeout=10)
        return ("", 204) if resp.status_code in (200, 204) else (jsonify(resp.json()), resp.status_code)
    except Exception as e:
        return jsonify({"error": str(e)}), 502


# ── AI image generation ───────────────────────────────────────────────────────

class AIImageError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


def _provider_error(resp):
    try:
        err = resp.json().get("error")
        msg = err if isinstance(err, str) else (err or {}).get("message")
    except (ValueError, AttributeError):
        msg = None
    return msg or f"HTTP {resp.status_code}"


def _openai_style(url, prompt, model, key, b64_format, timeout, extra=None):
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    payload = {"model": model, "prompt": prompt, "size": "1024x1024", "n": 1, **(extra or {})}
    if b64_format:
        payload["response_format"] = "b64_json"
    resp = http.post(url, headers=headers, json=payload, timeout=timeout)
    if not resp.ok:
        raise AIImageError(_provider_error(resp))
    item = ((resp.json().get("data")) or [{}])[0]
    if item.get("b64_json"):
        return base64.b64decode(item["b64_json"]), "image/png"
    if item.get("url"):
        r = http.get(item["url"], timeout=60)
        r.raise_for_status()
        return r.content, r.headers.get("Content-Type", "image/png").split(";")[0].strip()
    raise AIImageError("no image returned")


def _gemini(prompt, model, key):
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    resp = http.post(url, headers={"x-goog-api-key": key, "Content-Type": "application/json"},
                     json={"contents": [{"parts": [{"text": prompt}]}]}, timeout=120)
    if not resp.ok:
        raise AIImageError(_provider_error(resp))
    for cand in resp.json().get("candidates") or []:
        for part in (cand.get("content") or {}).get("parts") or []:
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                mime = inline.get("mimeType") or inline.get("mime_type") or "image/png"
                return base64.b64decode(inline["data"]), mime
    raise AIImageError("no image returned")


AI_DEFAULT_MODELS = {"openai": "gpt-image-2", "gemini": "gemini-2.5-flash-image"}


def _generate_image(prompt, transparent=False):
    """Dispatch to the configured provider; returns (bytes, mime)."""
    provider = os.getenv("AI_IMAGE_PROVIDER", "")
    model = os.getenv("AI_IMAGE_MODEL", "").strip()
    key = os.getenv("AI_IMAGE_API_KEY", "")
    base = os.getenv("AI_IMAGE_BASE_URL", "").strip()
    not_configured = AIImageError(
        "AI image provider not configured. Set it up in Settings.", 400)
    try:
        if provider == "openai":
            if not key:
                raise not_configured
            model = model or AI_DEFAULT_MODELS["openai"]
            url = "https://api.openai.com/v1/images/generations"
            dalle = model.startswith("dall-e")
            # Most gpt-image models can return real alpha; others fall back to the cut-out.
            extra = ({"background": "transparent", "output_format": "png"}
                     if transparent and model.startswith("gpt-image") else None)
            try:
                return _openai_style(url, prompt, model, key, dalle, 120, extra)
            except AIImageError as e:
                # Some gpt-image models reject transparency (e.g. gpt-image-2): retry
                # opaque and let the cut-out remove the background.
                if not extra or not re.search(r"background|transparen", str(e), re.IGNORECASE):
                    raise
                return _openai_style(url, prompt, model, key, dalle, 120)
        if provider == "gemini":
            if not key:
                raise not_configured
            return _gemini(prompt, model or AI_DEFAULT_MODELS["gemini"], key)
        if provider == "compatible":
            if not base or not model:
                raise not_configured
            return _openai_style(f"{base.rstrip('/')}/images/generations", prompt,
                                 model, key, True, 120)
    except http.exceptions.RequestException as e:
        raise AIImageError(str(e))
    raise not_configured


def _cut_out_background(data, mime):
    """Make the white background (and its grey shadow) that touches the image edges transparent,
    for providers (e.g. Gemini) that can't return alpha. Images that already have
    real transparency are returned unchanged."""
    im = Image.open(io.BytesIO(data))
    if im.convert("RGBA").getchannel("A").getextrema()[0] < 255:
        return data, mime
    rgb = im.convert("RGB")
    # Background = near-grey pixels connected to the edge: the white backdrop plus
    # the contact shadow Gemini draws even when told not to. Saturated subject
    # pixels stop the fill.
    r, g, b = rgb.split()
    lo = ImageChops.darker(ImageChops.darker(r, g), b)
    hi = ImageChops.lighter(ImageChops.lighter(r, g), b)
    grey = ImageChops.subtract(hi, lo).point(lambda v: 255 if v <= 32 else 0)
    w, h = grey.size
    edges = ([(x, y) for x in range(w) for y in (0, h - 1)]
             + [(x, y) for y in range(h) for x in (0, w - 1)])
    for xy in edges:
        if grey.getpixel(xy) == 255:
            ImageDraw.floodfill(grey, xy, 128)  # mark bg connected to the edge
    bg = grey.point(lambda v: 255 if v == 128 else 0).filter(ImageFilter.GaussianBlur(1))
    # In the background, white -> clear and grey -> translucent black, so the
    # shadow fades out instead of leaving a pale ring.
    shade = lo.point(lambda v: max(0, min(255, (245 - v) * 2)))
    alpha = Image.composite(shade, Image.new("L", rgb.size, 255), bg)
    rgb = Image.composite(Image.new("RGB", rgb.size), rgb, bg)
    rgb.putalpha(alpha)
    buf = io.BytesIO()
    rgb.save(buf, "PNG")
    return buf.getvalue(), "image/png"


# Model ids that can't do chat, by substring (OpenAI lists everything together).
_NOT_CHAT = ("image", "audio", "realtime", "tts", "transcribe", "search", "embedding",
             "instruct", "moderation", "whisper", "dall-e", "davinci", "babbage", "aqa")


def _list_models(provider, key, base):
    """(image model ids, chat model ids) the provider offers, each sorted."""
    if provider == "openai":
        r = http.get("https://api.openai.com/v1/models",
                     headers={"Authorization": f"Bearer {key}"}, timeout=20)
        if not r.ok:
            raise AIImageError(_provider_error(r))
        ids = [m.get("id", "") for m in r.json().get("data") or []]
        image = [i for i in ids if i.startswith(("gpt-image", "chatgpt-image", "dall-e"))]
        chat = [i for i in ids if i.startswith(("gpt-", "chatgpt-", "o1", "o3", "o4"))
                and not any(x in i for x in _NOT_CHAT)]
        return sorted(image), sorted(chat)
    if provider == "gemini":
        r = http.get("https://generativelanguage.googleapis.com/v1beta/models",
                     headers={"x-goog-api-key": key}, params={"pageSize": 1000}, timeout=20)
        if not r.ok:
            raise AIImageError(_provider_error(r))
        names = [m["name"].removeprefix("models/") for m in r.json().get("models") or []
                 if "generateContent" in (m.get("supportedGenerationMethods") or [])]
        image = [n for n in names if "image" in n]
        chat = [n for n in names if n.startswith(("gemini", "gemma"))
                and not any(x in n for x in _NOT_CHAT)]
        return sorted(image), sorted(chat)
    if provider == "compatible":  # no way to tell model kinds apart; list them all
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        r = http.get(f"{base.rstrip('/')}/models", headers=headers, timeout=20)
        if not r.ok:
            raise AIImageError(_provider_error(r))
        ids = sorted(m.get("id", "") for m in r.json().get("data") or [] if m.get("id"))
        return ids, ids
    raise AIImageError("Choose a provider first.", 400)


@app.route("/api/ai/settings")
def ai_settings():
    """Every AI setting for the Manage → AI card. Keys are reported only as set."""
    if not _logged_in():
        return jsonify({"error": "unauthorized"}), 401
    denied = _menu_role_denied(AI_DENIED)
    if denied:
        return denied
    engine = _suggest_engine()
    return jsonify({
        "ai_provider":          os.getenv("AI_IMAGE_PROVIDER", ""),
        "ai_model":             os.getenv("AI_IMAGE_MODEL", ""),
        "ai_base_url":          os.getenv("AI_IMAGE_BASE_URL", ""),
        "ai_key_set":           bool(os.getenv("AI_IMAGE_API_KEY")),
        "ai_prompt_ingredient": os.getenv("AI_PROMPT_INGREDIENT", ""),
        "ai_prompt_cocktail":   os.getenv("AI_PROMPT_COCKTAIL", ""),
        "typesafe_key_set":     bool(os.getenv("TYPESAFE_API_KEY")),
        "typesafe_enabled":     _typesafe_enabled(),
        "menu_suggest_model":   os.getenv("MENU_SUGGEST_MODEL", ""),
        "engine":               engine[0] if engine else None,
    })


@app.route("/api/ai/models", methods=["POST"])
def ai_models():
    if not _logged_in():
        return jsonify({"error": "unauthorized"}), 401
    denied = _menu_role_denied(AI_DENIED)
    if denied:
        return denied
    body = request.get_json(force=True, silent=True) or {}
    provider = str(body.get("provider") or "").strip()
    base = str(body.get("base_url") or "").strip()
    key = str(body.get("api_key") or "")
    if not key and provider == os.getenv("AI_IMAGE_PROVIDER", ""):
        key = os.getenv("AI_IMAGE_API_KEY", "")  # saved key never leaves the server
    if provider in ("openai", "gemini") and not key:
        return jsonify({"error": "Enter an API key to load models."}), 400
    if provider == "compatible" and not base:
        return jsonify({"error": "Enter a base URL to load models."}), 400
    try:
        image, chat = _list_models(provider, key, base)
    except AIImageError as e:
        return jsonify({"error": str(e)}), e.status
    except (http.exceptions.RequestException, ValueError, KeyError) as e:
        return jsonify({"error": str(e)}), 502
    return jsonify({"models": image, "default": AI_DEFAULT_MODELS.get(provider, ""),
                    "chat_models": chat,
                    "chat_default": menu_suggest.LLM_DEFAULT_MODELS.get(provider, "")})


@app.route("/api/ai/image", methods=["POST"])
def ai_image():
    if not _logged_in():
        return jsonify({"error": "unauthorized"}), 401
    body = request.get_json(force=True, silent=True) or {}
    prompt = str(body.get("prompt") or "").strip()
    if not prompt:
        return jsonify({"error": "prompt required"}), 400
    transparent = bool(body.get("transparent"))
    try:
        data, mime = _generate_image(prompt, transparent)
        if transparent:
            data, mime = _cut_out_background(data, mime)
    except AIImageError as e:
        return jsonify({"error": str(e)}), e.status
    b64 = base64.b64encode(data).decode()
    return jsonify({"image": f"data:{mime};base64,{b64}"})


# ── Recipe import ─────────────────────────────────────────────────────────────

def _ba_scrape(url, html=None):
    """Ask Bar Assistant to scrape; returns a draft dict or None on any failure."""
    payload = {"source": url}
    if html is not None:
        payload["html_content"] = html
    try:
        resp = http.post(ba_url("/import/scrape"), headers=ba_headers(), json=payload, timeout=10)
        if not resp.ok:
            return None
        return from_draft2(resp.json()["data"]["schema"])
    except (http.exceptions.RequestException, ValueError, KeyError, TypeError, AttributeError):
        return None


@app.route("/api/import/scrape", methods=["POST"])
def import_scrape():
    """Turn a URL (or pasted HTML) into a Bar Assistant schema-v4 draft."""
    if not _logged_in():
        return jsonify({"error": "unauthorized"}), 401
    body = request.get_json(silent=True) or {}
    url = (body.get("url") or "").strip()
    html = body.get("html")
    if not url and html:
        # Pasted source: the URL is optional; take it from the page if present.
        url = scrapers.page_url(html) or ""
        if url and not _is_public_http_url(url):
            url = ""
    elif not url:
        return jsonify({"error": "url required"}), 400
    elif not _is_public_http_url(url):
        return jsonify({"error": "URL not allowed"}), 400

    if not html:
        try:
            html = fetch_html(url, _is_public_http_url, user_agent=f"sugar-rim/{APP_VERSION}")
        except UrlNotAllowed:
            return jsonify({"error": "URL not allowed"}), 400
        except FetchBlocked:
            draft = _ba_scrape(url)
            if draft:
                return jsonify({"data": draft, "scraper": "bar-assistant"})
            return jsonify({"error": "This site blocked the fetch. Try pasting the page HTML instead."}), 422
        except FetchError as e:
            return jsonify({"error": f"Could not fetch the page: {e}"}), 502

    try:
        draft, name = scrapers.scrape(url, html)
        return jsonify({"data": draft, "scraper": name})
    except scrapers.NoRecipeFound:
        pass
    draft = _ba_scrape(url, html=html)
    if draft:
        return jsonify({"data": draft, "scraper": "bar-assistant"})
    return jsonify({"error": "No recipe found on this page"}), 422


@app.route("/api/import/match", methods=["POST"])
def import_match():
    """Rank the bar's existing ingredients against each given name."""
    if not _logged_in():
        return jsonify({"error": "unauthorized"}), 401
    body = request.get_json(silent=True) or {}
    names = body.get("names")
    if (
        not isinstance(names, list)
        or len(names) > 50
        or not all(isinstance(n, str) for n in names)
    ):
        return jsonify({"error": "names must be a list of up to 50 strings"}), 400
    pool, page = [], 1
    try:
        while True:
            resp = http.get(ba_url("/ingredients"), headers=ba_headers(), timeout=10,
                            params={"per_page": 500, "page": page})
            if not resp.ok:
                return jsonify({"error": "Bar Assistant ingredient lookup failed"}), 502
            payload = resp.json()
            for i in payload.get("data") or []:
                pool.append({"id": i.get("id"), "name": i.get("name"),
                             "on_shelf": bool(i.get("in_shelf") or i.get("in_bar_shelf"))})
            last = ((payload.get("meta") or {}).get("last_page")) or 1
            if page >= last:
                break
            page += 1
    except (http.exceptions.RequestException, ValueError, AttributeError, TypeError) as e:
        return jsonify({"error": str(e)}), 502
    return jsonify({"matches": [rank_ingredients(n, pool) for n in names]})


@app.route("/api/import/cocktail", methods=["POST"])
def import_cocktail():
    """Save a draft to Bar Assistant; returns the new cocktail id."""
    if not _logged_in():
        return jsonify({"error": "unauthorized"}), 401
    body = request.get_json(silent=True) or {}
    draft = body.get("draft")
    if not isinstance(draft, dict):
        return jsonify({"error": "draft required"}), 400
    try:
        resp = http.post(ba_url("/import/cocktail"), headers=ba_headers(), timeout=25,
                         json={"source": to_draft2(draft), "duplicate_actions": "none"},
                         allow_redirects=False)
    except http.exceptions.ConnectionError:
        return jsonify({"error": "Cannot reach Bar Assistant API. Check your API URL in Settings."}), 502
    except http.exceptions.RequestException as e:
        return jsonify({"error": str(e)}), 502
    try:
        data = resp.json()
    except ValueError:
        data = {"error": resp.text}
    if resp.status_code >= 400:
        return jsonify(data), resp.status_code
    new_id = None
    m = re.search(r"/cocktails/(\d+)", resp.headers.get("Location", ""))
    if m:
        new_id = int(m.group(1))
    elif isinstance(data, dict) and isinstance(data.get("data"), dict):
        new_id = data["data"].get("id")
    if new_id is None:
        return jsonify({"error": "Import succeeded but no cocktail id was returned"}), 502
    return jsonify({"id": new_id}), 201


# ── Bar shelf ─────────────────────────────────────────────────────────────────
# Uses /bars/{id}/... endpoints — bar ID is in the URL, no Bar-Assistant-Bar-Id
# header required, so bar_ctx=False. Requires ability:* on the token.

@app.route("/api/shelf")
def shelf():
    bid, err = bar_id_or_err()
    if err:
        return err
    # Forward query params and default to a high per_page so the full shelf
    # comes back — BA's default page size otherwise truncates the list
    # (e.g. ingredients past "S" silently dropped). Mirrors the cocktails cap.
    params = request.args.to_dict(flat=False)
    params.setdefault("per_page", ["500"])
    return proxy("GET", f"/bars/{bid}/ingredients", bar_ctx=False, params=params)


@app.route("/api/shelf/batch", methods=["POST"])
def shelf_batch():
    bid, err = bar_id_or_err()
    if err:
        return err
    return proxy("POST", f"/bars/{bid}/ingredients/batch-store", bar_ctx=False, json=request.get_json(force=True))


@app.route("/api/shelf/batch-delete", methods=["POST"])
def shelf_batch_delete():
    bid, err = bar_id_or_err()
    if err:
        return err
    return proxy("POST", f"/bars/{bid}/ingredients/batch-delete", bar_ctx=False, json=request.get_json(force=True))


# ── Shopping list ─────────────────────────────────────────────────────────────

@app.route("/api/shopping-list")
def shopping_list():
    uid = get_user_id()
    if not uid:
        return jsonify({"error": "Could not determine user ID — are you logged in?"}), 400
    return proxy("GET", f"/users/{uid}/shopping-list")


@app.route("/api/shopping-list/batch", methods=["POST"])
def shopping_list_batch():
    uid = get_user_id()
    if not uid:
        return jsonify({"error": "Could not determine user ID — are you logged in?"}), 400
    return proxy("POST", f"/users/{uid}/shopping-list/batch-store", json=request.get_json(force=True))


@app.route("/api/shopping-list/batch-delete", methods=["POST"])
def shopping_list_batch_delete():
    uid = get_user_id()
    if not uid:
        return jsonify({"error": "Could not determine user ID — are you logged in?"}), 400
    return proxy("POST", f"/users/{uid}/shopping-list/batch-delete", json=request.get_json(force=True))


# ── Tokens ────────────────────────────────────────────────────────────────────

@app.route("/api/tokens", methods=["GET", "POST"])
def tokens():
    if request.method == "POST":
        return proxy("POST", "/tokens", bar_ctx=False, json=request.get_json(force=True))
    return proxy("GET", "/tokens", bar_ctx=False)


@app.route("/api/tokens/<tid>", methods=["DELETE"])
def delete_token(tid):
    return proxy("DELETE", f"/tokens/{tid}", bar_ctx=False)


# ── Favorites ─────────────────────────────────────────────────────────────────
@app.route("/api/favorites")
def favorites():
    uid = get_user_id()
    if not uid:
        return jsonify({"error": "Could not determine user ID — are you logged in?"}), 400
    return proxy("GET", f"/users/{uid}/cocktails/favorites", params={"per_page": "500"})


# ── Profile ───────────────────────────────────────────────────────────────────
# Requires ability:* on the token. Used for display only; failures are non-fatal.

@app.route("/api/profile", methods=["GET", "PUT"])
def profile():
    if request.method == "PUT":
        return proxy("PUT", "/profile", bar_ctx=False, json=request.get_json(force=True))
    return proxy("GET", "/profile", bar_ctx=False)


# ── Reference data ────────────────────────────────────────────────────────────

@app.route("/api/glasses", methods=["GET", "POST"])
def glasses():
    if request.method == "POST":
        return proxy("POST", "/glasses", json=request.get_json(force=True))
    return proxy("GET", "/glasses")


@app.route("/api/glasses/<int:gid>", methods=["PUT", "DELETE"])
def glass_detail(gid):
    if request.method == "PUT":
        return proxy("PUT", f"/glasses/{gid}", json=request.get_json(force=True))
    return proxy("DELETE", f"/glasses/{gid}")


@app.route("/api/tags")
def tags():
    return proxy("GET", "/tags")


@app.route("/api/methods", methods=["GET", "POST"])
def methods():
    if request.method == "POST":
        return proxy("POST", "/cocktail-methods", json=request.get_json(force=True))
    return proxy("GET", "/cocktail-methods")


@app.route("/api/methods/<int:mid>", methods=["PUT", "DELETE"])
def method_detail(mid):
    if request.method == "PUT":
        return proxy("PUT", f"/cocktail-methods/{mid}", json=request.get_json(force=True))
    return proxy("DELETE", f"/cocktail-methods/{mid}")


# ── Server ────────────────────────────────────────────────────────────────────

@app.route("/api/server/version")
def server_version():
    return proxy("GET", "/server/version", bar_ctx=False)


def _log_startup():
    log = logging.getLogger(__name__)
    api_url   = os.getenv("BA_API_URL", "")
    bar_id    = os.getenv("BA_BAR_ID", "")
    has_token = bool(os.getenv("BA_API_TOKEN", ""))

    api_version = "unavailable"
    if api_url:
        try:
            r = http.get(
                ba_url("/server/version"),
                headers={"Accept": "application/json"},
                timeout=5,
            )
            if r.ok:
                api_version = r.json().get("data", {}).get("version", "unknown")
        except Exception:
            pass

    log.info("=" * 50)
    log.info("sugar-rim v%s", APP_VERSION)
    log.info("Bar Assistant API : %s", api_url or "not configured")
    log.info("BA API version    : %s", api_version)
    log.info("API token         : %s", "set" if has_token else "not set")
    log.info("Active bar ID     : %s", bar_id or "not set")
    log.info("=" * 50)


logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
_log_startup()


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)
