import { Injectable } from "@nestjs/common";
import { FrontendMonitorClickHouseService } from "../../../models/clickhouse/frontend-monitor-clickhouse.service";
import { FRONTEND_MONITOR_CONFIG } from "../../../shared/frontend-monitor-config";
import { ClickHouseFilter, clickHousePagination } from "../../../shared/clickhouse-query.util";

@Injectable()
export class ErrorService {
  constructor(private readonly ch: FrontendMonitorClickHouseService) {}

  async getAverageErrorList(query: Record<string, unknown>) {
    const {
      appKey,
      beginTime,
      endTime,
      type = "",
      realTime,
      resourceUrl,
      pageSize = FRONTEND_MONITOR_CONFIG.pageSize,
      uid,
      phone,
    } = query;
    const { pageNo, limit, skip } = clickHousePagination(query.pageNo || 1, pageSize);
    const filter = new ClickHouseFilter()
      .contains("resourceUrl", "resourceUrl", resourceUrl)
      .contains("phone", "phone", phone)
      .contains("uid", "uid", uid)
      .timeRange(beginTime, endTime);
    if (type) filter.add("type IN ({typeArr:Array(String)})", { typeArr: String(type).split("|") });
    const { where, queryParams } = filter.build();
    const model = await this.ch.WebError(String(appKey));

    if (String(realTime) === "1") {
      const total = await model.find({ where, select: "count() as total", queryParams });
      const list = await model.find({
        where,
        select: "*",
        limit,
        skip,
        orderBy: "createTime DESC",
        queryParams,
      });
      list.forEach((item: Record<string, unknown>) => (item._id = { ...item }));
      return { dataList: list, totalNum: total?.[0]?.total || 0, pageNo };
    }

    let groupBy = "";
    if (type === "script") groupBy = "resourceUrl,name,type";
    else if (type === "resource") groupBy = "resourceUrl,type";
    else if (type === "ajax|fetch") groupBy = "resourceUrl,status,type";
    else if (type === "bussiness-ajax|bussiness-fetch") groupBy = "resourceUrl,status,type";
    else if (type === "log") groupBy = "resourceUrl,type";
    // A rejected promise was split out of `log`; the frontend folds it into the
    // script tab because it is a runtime error, so it needs script's grouping.
    else if (type === "script|promise-rejection") groupBy = "resourceUrl,name,type";

    // An absent or unrecognized type leaves groupBy empty; an empty grouping
    // prefix would emit a leading comma in the select list (invalid SQL) and an
    // empty GROUP BY clause, so the aggregate degrades to one ungrouped row.
    const listSelect = groupBy
      ? `${groupBy}, MAX(createTime) AS lastCreateTime,COUNT() AS count,COUNT(DISTINCT markUser) AS userNum,groupArray(msg)[1] AS lastMsg`
      : "MAX(createTime) AS lastCreateTime,COUNT() AS count,COUNT(DISTINCT markUser) AS userNum,groupArray(msg)[1] AS lastMsg";
    const countQuery = model.find([
      { where, groupBy: groupBy || undefined, select: "COUNT()", queryParams },
      { select: "count() as total" },
    ]);
    const listQuery = model.find({
      where,
      select: listSelect,
      groupBy: groupBy || undefined,
      limit,
      skip,
      orderBy: "count DESC",
      queryParams,
    });
    const [count, list] = await Promise.all([countQuery, listQuery]);
    list.forEach((item: Record<string, unknown>) => (item._id = { ...item }));
    return { dataList: list, totalNum: count?.[0]?.total || 0, pageNo };
  }

  async getOneErrorList(query: Record<string, unknown>) {
    const { appKey, url, name = "", status = "", type = "", beginTime, endTime, phone = "", uid = "" } = query;
    const { pageNo, limit, skip } = clickHousePagination(
      query.pageNo || 1,
      query.pageSize || FRONTEND_MONITOR_CONFIG.pageSize,
    );
    const { where, queryParams } = new ClickHouseFilter()
      .equal("resourceUrl", "url", url)
      .equal("name", "name", name)
      .equal("status", "status", status)
      .equal("type", "type", type)
      .contains("phone", "phone", phone)
      .contains("uid", "uid", uid)
      .timeRange(beginTime, endTime)
      .build();
    const model = await this.ch.WebError(String(appKey));
    const countQuery = model.find({ where, select: "count() as total", queryParams });
    const listQuery = model.find({
      where,
      select: "*",
      limit,
      skip,
      orderBy: "createTime DESC",
      queryParams,
    });
    const groupBy = "resourceUrl";
    const otherQuery = model.find({
      where,
      select: `${groupBy},MIN(createTime) AS first,MAX(createTime) AS last,COUNT() AS count,COUNT(DISTINCT markUser) AS userNum`,
      limit,
      groupBy,
      queryParams,
    });
    const [count, list, other] = await Promise.all([countQuery, listQuery, otherQuery]);
    list.forEach((item: Record<string, unknown>) => (item._id = { ...item }));
    let userNum = 0,
      first = "",
      last = "";
    if (other.length > 0) {
      userNum = Number(other[0].userNum) || 0;
      first = String(other[0].first ?? "");
      last = String(other[0].last ?? "");
    }
    return { dataList: list, totalNum: count?.[0]?.total || 0, pageNo, first, last, userNum };
  }

  async getMarkUserErrorListCH(appKey: string, opts: { markUser?: string; beginTime?: string; endTime?: string }) {
    const { where, queryParams } = new ClickHouseFilter()
      .equal("markUser", "markUser", opts.markUser)
      .timeRange(opts.beginTime, opts.endTime, true)
      .build();
    const model = await this.ch.WebError(appKey);
    const list = await model.find({ where, select: "*", orderBy: "createTime ASC", queryParams });
    return { list };
  }
}
