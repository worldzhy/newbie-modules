import { Injectable } from "@nestjs/common";
import { FRONTEND_MONITOR_CONFIG } from "../../../shared/frontend-monitor-config";
import { ClickHouseFilter, clickHousePagination } from "../../../shared/clickhouse-query.util";
import { FrontendMonitorClickHouseService } from "../../../models/clickhouse/frontend-monitor-clickhouse.service";

@Injectable()
export class AjaxService {
  constructor(private readonly ch: FrontendMonitorClickHouseService) {}

  async getPageAjaxsAvg(appKey: string, url?: string, beginTime?: string, endTime?: string) {
    const { where, queryParams } = new ClickHouseFilter()
      .equal("callUrl", "url", url)
      .timeRange(beginTime, endTime)
      .build();
    const model = await this.ch.WebAjax(appKey);
    const countQuery = model.find([
      { where, select: "url", groupBy: "url,method", queryParams },
      { select: "count() as total" },
    ]);
    const listQuery = model.find({
      where,
      select: "url,method,count() as count,floor(avg(duration)) as durationAvg,floor(avg(bodySize)) as bodySize",
      groupBy: "url,method",
      orderBy: "durationAvg DESC",
      queryParams,
    });
    const [count, list] = await Promise.all([countQuery, listQuery]);
    list.forEach((item: Record<string, unknown>) => {
      item._id = { method: item.method, url: item.url };
      item.duration = item.durationAvg;
    });
    return { dataList: list, totalNum: count?.[0]?.total || 0, pageNo: 1 };
  }

  async getAverageAjaxList(query: Record<string, unknown>) {
    const { appKey, beginTime, endTime, type = 1, url, pageSize = FRONTEND_MONITOR_CONFIG.pageSize } = query;
    const { pageNo, limit, skip } = clickHousePagination(query.pageNo || 1, pageSize);
    const filter = new ClickHouseFilter();
    if (parseInt(String(type)) === 2) filter.add("duration > 2000");
    filter.contains("url", "url", url).timeRange(beginTime, endTime);
    const { where, queryParams } = filter.build();
    const model = await this.ch.WebAjax(String(appKey));
    const countQuery = model.find([
      { where, select: "url", groupBy: "url,method", queryParams },
      { select: "count() as total" },
    ]);
    const listQuery = model.find({
      where,
      select: "url,method,count() as count,floor(avg(duration)) as durationAvg,floor(avg(bodySize)) as bodySize",
      groupBy: "url,method",
      limit,
      skip,
      orderBy: "durationAvg DESC",
      queryParams,
    });
    const [count, list] = await Promise.all([countQuery, listQuery]);
    list.forEach((item: Record<string, unknown>) => {
      item._id = { method: item.method, url: item.url };
      item.duration = item.durationAvg;
    });
    return { dataList: list, totalNum: count?.[0]?.total || 0, pageNo };
  }

  async getOneAjaxList(
    appKey: string,
    url?: string,
    pageNo = 1,
    pageSize = 15,
    beginTime?: string,
    endTime?: string,
    type?: number,
  ) {
    type = Number(type || 1);
    const { pageNo: normalizedPageNo, limit, skip } = clickHousePagination(pageNo, pageSize);
    pageNo = normalizedPageNo;
    const filter = new ClickHouseFilter();
    if (parseInt(String(type)) === 2) filter.add("duration > 2000");
    filter.contains("url", "url", url).timeRange(beginTime, endTime);
    const { where, queryParams } = filter.build();
    const model = await this.ch.WebAjax(appKey);
    const countQuery = model.find([{ where, select: "url", queryParams }, { select: "count() as total" }]);
    const listQuery = model.find({
      where,
      select: "*",
      limit,
      skip,
      orderBy: "createTime DESC",
      queryParams,
    });
    const [count, list] = await Promise.all([countQuery, listQuery]);
    return { dataList: list, totalNum: count?.[0]?.total || 0, pageNo };
  }

  async getMarkUserAjaxList(appKey: string, opts: { markUser?: string; beginTime?: string; endTime?: string }) {
    const { where, queryParams } = new ClickHouseFilter()
      .equal("markUser", "markUser", opts.markUser)
      .timeRange(opts.beginTime, opts.endTime, true)
      .build();
    const model = await this.ch.WebAjax(appKey);
    const list = await model.find({ where, select: "*", orderBy: "createTime ASC", queryParams });
    return { list };
  }
}
