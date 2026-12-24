import json

import pytest

import app as app_module
from tests.test_import_routes import Resp

PUNCH = {
    "id": 589,
    "name": "Punch",
    "tags": [],
    "ingredients": [
        {"amount": 1, "units": "cup", "ingredient": {"id": 1, "name": "Sugar"}},
        {"amount": 68, "units": "oz", "ingredient": {"id": 2, "name": "Club Soda"}},
    ],
}
MOJITO = {
    "id": 5,
    "name": "Mojito",
    "ingredients": [{"amount": 60, "units": "ml", "ingredient": {"id": 3, "name": "Rum"}}],
}
SYRUP = {"name": "Syrup", "amount": 10, "units": "oz", "ingredient_ids": [1]}
SETUP = {"servings": 16, "prep": SYRUP}


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(app_module, "ENV_PATH", str(tmp_path / ".env"))
    monkeypatch.setenv("BA_API_URL", "http://ba.test")

    def request(method, url, headers=None, **kw):
        assert method == "GET", "recipes in BA are never written"
        if "Authorization" not in headers:
            return Resp(401, json_data={"message": "Unauthenticated."})
        found = {"589": PUNCH, "5": MOJITO}.get(url.rsplit("/", 1)[-1])
        return Resp(json_data={"data": dict(found)}) if found else Resp(404, json_data={})

    monkeypatch.setattr(app_module.http, "request", request)
    c = app_module.app.test_client()
    with c.session_transaction() as s:
        s["ba_token"] = "tok"
    return c


def info(client, cid):
    return client.get(f"/api/cocktails/{cid}").get_json()["data"]["batch"]


def test_only_batch_recipes_get_the_view(client):
    assert info(client, 589) == {"setup": None}
    assert info(client, 5) is None


def test_setup_is_saved_and_can_be_changed(client):
    assert client.put("/api/cocktails/589/batch", json=SETUP).get_json() == {"data": SETUP}
    assert info(client, 589) == {"setup": SETUP}
    client.put("/api/cocktails/5/batch", json={"servings": 2})
    client.put("/api/cocktails/589/batch", json={"servings": 12, "prep": None})
    assert info(client, 589) == {"setup": {"servings": 12, "prep": None}}
    assert info(client, 5) == {"setup": {"servings": 2, "prep": None}}


@pytest.mark.parametrize(
    "body",
    [
        None,
        [],
        {},
        {"servings": 0},
        {"servings": 501},
        {"servings": 1.5},
        {"servings": True},
        {"servings": "16"},
        {"servings": 16, "prep": "syrup"},
        {"servings": 16, "prep": {**SYRUP, "ingredient_ids": []}},
        {"servings": 16, "prep": {**SYRUP, "ingredient_ids": [3]}},
        {"servings": 16, "prep": {**SYRUP, "ingredient_ids": [[1]]}},
        {"servings": 16, "prep": {**SYRUP, "name": " "}},
        {"servings": 16, "prep": {**SYRUP, "amount": 0}},
        {"servings": 16, "prep": {**SYRUP, "amount": float("nan")}},
        {"servings": 16, "prep": {**SYRUP, "units": "cup"}},
    ],
)
def test_bad_setups_are_rejected(client, body):
    assert client.put("/api/cocktails/589/batch", json=body).status_code == 422
    assert info(client, 589) == {"setup": None}


def test_signed_out_or_unknown_recipe_cannot_save(client, tmp_path):
    assert client.put("/api/cocktails/99/batch", json=SETUP).status_code == 404
    guest = app_module.app.test_client()
    assert guest.put("/api/cocktails/589/batch", json=SETUP).status_code == 401
    assert not (tmp_path / "batch.json").exists()


def test_damaged_file_is_ignored_but_not_overwritten(client, tmp_path):
    (tmp_path / "batch.json").write_text("{oops")
    assert info(client, 589) == {"setup": None}
    assert client.put("/api/cocktails/589/batch", json=SETUP).status_code == 500
    assert (tmp_path / "batch.json").read_text() == "{oops"


def test_file_is_plain_json_keyed_by_cocktail(client, tmp_path):
    client.put("/api/cocktails/589/batch", json=SETUP)
    assert json.loads((tmp_path / "batch.json").read_text()) == {"589": SETUP}
