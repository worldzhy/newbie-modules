import assert from "node:assert/strict";
import test from "node:test";

import { ClickHouseFilter, clickHousePagination } from "./clickhouse-query.util";
import { mongoPagination, mongoPaginationStages } from "./mongo-query.util";

test("ClickHouseFilter combines bound exact, search, raw and time clauses", () => {
  const filter = new ClickHouseFilter()
    .equal("resourceUrl", "url", "/api/users")
    .contains("phone", "phone", "138")
    .add("duration > 2000")
    .add("type IN ({typeArr:Array(String)})", { typeArr: ["ajax", "fetch"] })
    .timeRange("2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z")
    .build();

  assert.equal(
    filter.where,
    "resourceUrl = {url:String} AND ilike(phone, {phone:String}) AND duration > 2000 AND " +
      "type IN ({typeArr:Array(String)}) AND createTime >= toDateTime({beginTime:String}) AND " +
      "createTime <= toDateTime({endTime:String})",
  );
  assert.deepEqual(filter.queryParams, {
    url: "/api/users",
    phone: "%138%",
    typeArr: ["ajax", "fetch"],
    beginTime: "2026-11-01T00:00:00.000Z",
    endTime: "2026-11-02T00:00:00.000Z",
  });
});

test("ClickHouseFilter omits empty values and supports an exclusive end bound", () => {
  const empty = new ClickHouseFilter().equal("url", "url", "").contains("uid", "uid", undefined).build();
  assert.equal(empty.where, undefined);
  assert.deepEqual(empty.queryParams, {});

  const range = new ClickHouseFilter().timeRange(undefined, "2026-11-02T00:00:00.000Z", true).build();
  assert.equal(range.where, "createTime < toDateTime({endTime:String})");
  assert.deepEqual(range.queryParams, { endTime: "2026-11-02T00:00:00.000Z" });
});

test("storage-specific pagination helpers coerce numeric strings", () => {
  assert.deepEqual(clickHousePagination("3", "20"), { pageNo: 3, limit: 20, skip: 40 });
  assert.deepEqual(mongoPagination("3", "20"), { pageNo: 3, limit: 20, skip: 40 });
  assert.deepEqual(mongoPaginationStages("3", "20"), [{ $skip: 40 }, { $limit: 20 }]);
});
