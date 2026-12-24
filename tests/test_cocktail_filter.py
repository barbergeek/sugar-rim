import pytest

import app as app_module
from tests.test_import_routes import Resp

NAMES = "filter[ingredient_name][]"


def _drink(cid, *ingredients):
    return {"id": cid, "ingredients": [{"ingredient": {"name": n}} for n in ingredients]}


# Two upstream pages; ids 1 and 4 have both gin and Campari.
PAGES = {
    1: [_drink(1, "Gin", "Campari"), _drink(2, "Gin", "Lemon Juice")],
    2: [_drink(3, "Old Tom Gin"), _drink(4, "London Dry Gin", "Campari")],
}


@pytest.fixture
def client(monkeypatch):
    def fake_get(url, headers=None, params=None, timeout=None):
        assert url.endswith("/cocktails")
        return Resp(200, json_data={"data": PAGES[params["page"]], "meta": {"last_page": 2}})

    monkeypatch.setattr(app_module.http, "get", fake_get)
    return app_module.app.test_client()


def test_several_ingredients_must_all_match(client):
    d = client.get("/api/cocktails", query_string={NAMES: ["Gin", "Campari"]}).get_json()
    assert [c["id"] for c in d["data"]] == [1, 4]
    assert d["meta"]["total"] == 2


def test_total_counts_every_match_when_paginated(client):
    q = {NAMES: ["Gin", "Campari"], "per_page": 1, "page": 2}
    d = client.get("/api/cocktails", query_string=q).get_json()
    assert [c["id"] for c in d["data"]] == [4]
    assert (d["meta"]["total"], d["meta"]["last_page"]) == (2, 2)


def test_upstream_error_status_is_kept(client, monkeypatch):
    monkeypatch.setattr(app_module.http, "get", lambda *a, **k: Resp(401, json_data={}))
    r = client.get("/api/cocktails", query_string={NAMES: ["Gin", "Campari"]})
    assert r.status_code == 401
