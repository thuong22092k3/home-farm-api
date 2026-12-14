import type { Entity } from './domain.js';

type NamedLocation = { id: string; name: string; cropType?: string; season?: string };
type NamedTree = NamedLocation & { lotId?: string; lotName?: string };

export function orderLocation(
  order: Entity,
  plots: Entity[],
  farms: Entity[],
  includeTrees = true,
) {
  const plotById = new Map(plots.map((plot) => [String(plot.id), plot]));
  const farmById = new Map(farms.map((farm) => [String(farm.id), farm]));
  const basePlotId = order.adoptionKind === 'TREE_GROUP'
    ? order.adoptionLotId ?? (Array.isArray(order.adoptionLotIds) ? order.adoptionLotIds[0] : undefined)
    : order.plotId;
  const basePlot = plotById.get(String(basePlotId));
  const treeIds = order.adoptionKind === 'TREE'
    ? [String(order.plotId)]
    : Array.isArray(order.adoptedTreeIds) && (order.adoptedTreeIds.length > 0 || order.adoptionKind !== 'LOT')
      ? order.adoptedTreeIds.filter((id): id is string => typeof id === 'string')
      : order.adoptionKind === 'LOT'
        ? plots.filter((plot) => plot.parentPlotId === order.plotId).map((plot) => String(plot.id))
        : [];
  const trees: NamedTree[] = treeIds.map((id) => {
    const tree = plotById.get(id);
    const lotId = typeof tree?.parentPlotId === 'string' ? tree.parentPlotId : undefined;
    const lot = lotId ? plotById.get(lotId) : undefined;
    return {
      id,
      name: String(tree?.name ?? tree?.cropType ?? id),
      ...(typeof tree?.cropType === 'string' ? { cropType: tree.cropType } : {}),
      ...(typeof tree?.season === 'string' ? { season: tree.season } : {}),
      ...(lotId ? { lotId } : {}),
      ...(lot ? { lotName: String(lot.name ?? lot.cropType ?? lot.id) } : {}),
    };
  });
  const lotIds = order.adoptionKind === 'LOT'
    ? [String(order.plotId)]
    : order.adoptionKind === 'TREE_GROUP'
      ? Array.isArray(order.adoptionLotIds)
        ? order.adoptionLotIds.filter((id): id is string => typeof id === 'string')
        : typeof order.adoptionLotId === 'string' ? [order.adoptionLotId] : []
      : trees.flatMap((tree) => tree.lotId ? [tree.lotId] : []);
  const lots: NamedLocation[] = [...new Set(lotIds)].flatMap((id) => {
    const lot = plotById.get(id);
    return lot ? [{
      id,
      name: String(lot.name ?? lot.cropType ?? id),
      ...(typeof lot.cropType === 'string' ? { cropType: lot.cropType } : {}),
      ...(typeof lot.season === 'string' ? { season: lot.season } : {}),
    }] : [];
  });
  const farmId = String(basePlot?.farmId ?? trees.map((tree) => {
    const treePlot = plotById.get(tree.id);
    const treeLot = typeof treePlot?.parentPlotId === 'string' ? plotById.get(treePlot.parentPlotId) : undefined;
    return treePlot?.farmId ?? treeLot?.farmId;
  }).find(Boolean) ?? '');
  const farm = farmById.get(farmId);
  const farmSummary = farm ? {
    id: farmId,
    name: String(farm.name ?? farmId),
    ...(typeof farm.region === 'string' ? { region: farm.region } : {}),
  } : undefined;
  return {
    ...(farmSummary ? { farm: farmSummary, farmName: farmSummary.name } : {}),
    lots,
    lotNames: lots.map((lot) => lot.name),
    treeCount: treeIds.length,
    ...(includeTrees ? { adoptedTrees: trees } : {}),
  };
}
