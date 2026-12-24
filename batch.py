"""Per-drink setup for batch recipes, kept by sugar-rim.

Bar Assistant has no servings field, so how many drinks a batch makes, and
which ingredients are made ahead into one (a syrup, say), live in batch.json
beside the real .env (/config in Docker). Recipes in BA are never changed.
"""

import json
import os
import tempfile
import threading

MAX_SERVINGS = 500
UNITS = ("oz", "ml")
_lock = threading.Lock()  # one read-modify-write at a time


def _path(env_path):
    return os.path.join(os.path.dirname(os.path.realpath(env_path)), "batch.json")


def load(env_path):
    """{cocktail id (str): setup}; {} if never saved. Raises if unreadable, so
    a save can't replace a damaged file with an empty one."""
    try:
        with open(_path(env_path)) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def save(env_path, cocktail_id, setup):
    with _lock:
        data = {**load(env_path), str(cocktail_id): setup}
        path = _path(env_path)
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".tmp")
        try:
            with os.fdopen(fd, "w") as f:
                json.dump(data, f)
            os.replace(tmp, path)
        except BaseException:
            os.remove(tmp)
            raise


def clean(body, ingredient_ids):
    """The setup to store, from the request body. Raises ValueError with a
    message for the user. ingredient_ids are the recipe's own."""
    if not isinstance(body, dict):
        raise ValueError("Invalid request")
    servings = body.get("servings")
    if type(servings) is not int or not 1 <= servings <= MAX_SERVINGS:
        raise ValueError(f"Drinks made must be a whole number from 1 to {MAX_SERVINGS}")
    prep = body.get("prep")
    if prep is None:
        return {"servings": servings, "prep": None}
    if not isinstance(prep, dict):
        raise ValueError("Invalid request")
    ids = prep.get("ingredient_ids")
    if (
        not isinstance(ids, list)
        or not ids
        or any(type(i) is not int or i not in ingredient_ids for i in ids)
    ):
        raise ValueError("Pick made-ahead ingredients from this recipe")
    name = prep.get("name")
    name = name.strip()[:80] if isinstance(name, str) else ""
    if not name:
        raise ValueError("Name what you made ahead")
    amount = prep.get("amount")
    if type(amount) not in (int, float) or not 0 < amount <= 100000:
        raise ValueError("Enter how much you made ahead")
    if prep.get("units") not in UNITS:
        raise ValueError("Made-ahead amount must be in oz or ml")
    return {
        "servings": servings,
        "prep": {"name": name, "amount": amount, "units": prep["units"], "ingredient_ids": ids},
    }
