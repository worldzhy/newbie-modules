export function mongoPagination(pageNo: unknown, pageSize: unknown) {
  const normalizedPageNo = Number(pageNo);
  const limit = Number(pageSize);
  return { pageNo: normalizedPageNo, limit, skip: (normalizedPageNo - 1) * limit };
}

export function mongoPaginationStages(pageNo: unknown, pageSize: unknown) {
  const { skip, limit } = mongoPagination(pageNo, pageSize);
  return [{ $skip: skip }, { $limit: limit }];
}
