#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using UnityEngine;

// Parsing procedural scripts and defining boxes, frames, walls, and polygons.
public partial class TeardownSceneModImporterWindow
{
    private const string BuiltInWallsVoxScriptPath = "BUILT-IN/voxscript/walls.lua";

    private static ProceduralVoxelDefinition CreateSolidBoxDefinition(
        XElement element,
        string objectName,
        Vector3Int requestedSize)
    {
        var materialId = ResolveTeardownMaterialIdFromElement(element, MaterialIdConcrete);
        var color = ParseColor32(
            GetAttribute(element, "color", ""),
            GetDefaultVoxelColor(materialId));

        return ProceduralVoxelDefinition.CreateSolidBox(
            string.IsNullOrWhiteSpace(objectName) ? "VoxBox" : objectName,
            requestedSize,
            materialId,
            color);
    }

    private static bool TryGetProceduralVoxScriptDefinition(
        XElement element,
        string currentXmlPath,
        ImportContext context,
        out ProceduralVoxelDefinition definition)
    {
        definition = null;

        var scriptRef = GetAttribute(element, "file", "");
        if (string.IsNullOrWhiteSpace(scriptRef))
            return false;

        var scriptPath = ResolveAssetReference(
            scriptRef,
            currentXmlPath,
            context.Options.TeardownModRootPath,
            context.Options.TeardownBuiltInRootPath,
            ".lua");
        var normalizedScriptPath = NormalizeAssetPath(string.IsNullOrWhiteSpace(scriptPath) ? scriptRef : scriptPath);
        var scriptName = Path.GetFileNameWithoutExtension(normalizedScriptPath);
        var parameters = element.Elements().FirstOrDefault(child => child.Name.LocalName == "parameters");

        if (IsBuiltInWallsVoxScriptReference(scriptRef) ||
            normalizedScriptPath.EndsWith("/walls.lua", StringComparison.OrdinalIgnoreCase))
        {
            var size = ParseProceduralScriptSize(parameters, new Vector3Int(100, 30, 100));
            var wallType = GetAttribute(parameters, "type", "BUILT-IN/brush/outerwall/brick.vox");
            var wallThickness = ResolveWallBrushThickness(wallType, currentXmlPath, context, 1);
            var materialId = ResolveTeardownMaterialIdFromText(
                string.Join(" ", wallType, GetAttribute(parameters, "material", ""), scriptRef),
                MaterialIdConcrete);
            var color = ParseColor32(GetAttribute(parameters, "color", ""), GetDefaultVoxelColor(materialId));

            definition = ProceduralVoxelDefinition.CreateWalls(
                string.IsNullOrWhiteSpace(scriptName) ? "walls" : scriptName,
                size,
                wallThickness,
                materialId,
                color,
                wallType);
            return true;
        }

        if (normalizedScriptPath.EndsWith("/window.lua", StringComparison.OrdinalIgnoreCase))
        {
            var size = ParseProceduralScriptSize(parameters, new Vector3Int(15, 17, 7));
            var frameThickness = Mathf.Max(1, ParseInt(GetAttribute(parameters, "frameThickness", ""), 1));
            var verticalDividers = Mathf.Max(0, ParseInt(GetAttribute(parameters, "verticalDividers", ""), 0));
            var dividerThickness = Mathf.Max(1, ParseInt(GetAttribute(parameters, "dividerThickness", ""), 1));
            var frameMaterial = ResolveTeardownMaterialId(GetAttribute(parameters, "frameMaterial", "metal"), MaterialIdWeakMetal);
            var frameColor = ParseColor32(GetAttribute(parameters, "frameColor", ""), GetDefaultVoxelColor(frameMaterial));
            var glassMaterial = ResolveTeardownMaterialId("glass", MaterialIdGlass);
            var glassColor = GetDefaultVoxelColor(glassMaterial);

            definition = ProceduralVoxelDefinition.CreateWindowFrame(
                string.IsNullOrWhiteSpace(scriptName) ? "window" : scriptName,
                size,
                frameThickness,
                verticalDividers,
                dividerThickness,
                frameMaterial,
                frameColor,
                glassMaterial,
                glassColor);
            return true;
        }

        if (normalizedScriptPath.EndsWith("/doorframe.lua", StringComparison.OrdinalIgnoreCase))
        {
            var size = ParseProceduralScriptSize(parameters, new Vector3Int(36, 47, 7));
            var frameThickness = Mathf.Max(1, ParseInt(GetAttribute(parameters, "frameThickness", ""), 1));
            var frameMaterial = ResolveTeardownMaterialId(GetAttribute(parameters, "frameMaterial", "metal"), MaterialIdWeakMetal);
            var frameColor = ParseColor32(GetAttribute(parameters, "frameColor", ""), GetDefaultVoxelColor(frameMaterial));

            definition = ProceduralVoxelDefinition.CreateDoorFrame(
                string.IsNullOrWhiteSpace(scriptName) ? "doorframe" : scriptName,
                size,
                frameThickness,
                frameMaterial,
                frameColor);
            return true;
        }

        return false;
    }

    internal static bool IsBuiltInWallsVoxScriptReference(string reference)
    {
        var normalized = NormalizeAssetPath(reference).TrimStart('/');
        if (string.IsNullOrWhiteSpace(normalized))
            return false;

        if (string.IsNullOrWhiteSpace(Path.GetExtension(normalized)))
            normalized += ".lua";

        return string.Equals(normalized, BuiltInWallsVoxScriptPath, StringComparison.OrdinalIgnoreCase);
    }

    private static int ResolveWallBrushThickness(
        string brushRef,
        string currentXmlPath,
        ImportContext context,
        int fallback)
    {
        fallback = Mathf.Max(1, fallback);
        if (string.IsNullOrWhiteSpace(brushRef))
            return fallback;

        var sourceObject = context.ResolveAnySourceObject(brushRef, currentXmlPath);
        var voxelBounds = GetVoxelBounds(sourceObject, context);
        if (!voxelBounds.HasVolumeSize)
            return fallback;

        return Mathf.Clamp(voxelBounds.PlacementSize.z, 1, 32);
    }

    private static bool TryCreateVoxagonDefinition(
        XElement element,
        ImportContext context,
        out ProceduralVoxelDefinition definition,
        out Vector3 localOffsetMeters)
    {
        definition = null;
        localOffsetMeters = Vector3.zero;

        var axis = GetAttribute(element, "axis", "y").Trim().ToLowerInvariant();
        if (axis.Length == 0)
            axis = "y";
        if (axis != "y")
        {
            context.Report.AddWarning("Skipped voxagon with unsupported axis '" + axis + "'. Only Y extrusion is supported.");
            return false;
        }

        var sourceVertices = new List<Vector2>();
        foreach (var vertex in element.Elements().Where(child => child.Name.LocalName == "vertex"))
        {
            if (TryParseVector2(GetAttribute(vertex, "pos", ""), out var position))
                sourceVertices.Add(position);
        }

        var extrude = ParseInt(GetAttribute(element, "extrude", "1"), 1);
        if (!TryBuildVoxagonGeometry(
                sourceVertices,
                context.Options.ElementScaleOrDefault(),
                extrude,
                out var size,
                out localOffsetMeters,
                out var localVertices))
        {
            context.Report.AddWarning("Skipped voxagon because it has fewer than three valid vertices.");
            return false;
        }

        var materialId = ResolveTeardownMaterialIdFromElement(element, MaterialIdConcrete);
        var color = ParseColor32(
            GetAttribute(element, "color", ""),
            GetDefaultVoxelColor(materialId));
        var brushRef = GetAttribute(element, "brush", "");
        var name = GetAttribute(element, "name", "");
        if (string.IsNullOrWhiteSpace(name))
            name = !string.IsNullOrWhiteSpace(brushRef)
                ? Path.GetFileNameWithoutExtension(NormalizeAssetPath(brushRef))
                : "voxagon";

        definition = ProceduralVoxelDefinition.CreatePolygonPrism(
            name,
            size,
            localVertices,
            materialId,
            color,
            extrude);
        return true;
    }

    private static Vector3Int ParseProceduralScriptSize(XElement parameters, Vector3Int fallback)
    {
        return MaxVector3Int(
            Vector3Int.one,
            ParseVector3Int(GetAttribute(parameters, "size", ""), fallback));
    }

    private enum ProceduralVoxelKind
    {
        SolidBox,
        WindowFrame,
        DoorFrame,
        Walls,
        PolygonPrism
    }

    private sealed class ProceduralVoxelDefinition
    {
        public ProceduralVoxelKind Kind;
        public string Name;
        public string Category;
        public string AssetName;
        public string CacheKey;
        public Vector3Int Size;
        public int FrameThickness;
        public int VerticalDividers;
        public int DividerThickness;
        public int WallThickness;
        public byte PrimaryMaterialId;
        public Color32 PrimaryColor;
        public byte SecondaryMaterialId;
        public Color32 SecondaryColor;
        public Vector2[] PolygonVertices;

        public static ProceduralVoxelDefinition CreateSolidBox(
            string name,
            Vector3Int size,
            byte materialId,
            Color32 color)
        {
            var assetName = "box_" + FormatVector3Int(size) +
                            "_m" + materialId.ToString(CultureInfo.InvariantCulture) +
                            "_c" + FormatColorForAssetPath(color);
            return CreateBase(
                ProceduralVoxelKind.SolidBox,
                name,
                "SolidBox",
                assetName,
                size,
                0,
                0,
                0,
                materialId,
                color,
                0,
                default(Color32));
        }

        public static ProceduralVoxelDefinition CreateWindowFrame(
            string name,
            Vector3Int size,
            int frameThickness,
            int verticalDividers,
            int dividerThickness,
            byte frameMaterialId,
            Color32 frameColor,
            byte glassMaterialId,
            Color32 glassColor)
        {
            var assetName = "window_" + FormatVector3Int(size) +
                            "_ft" + frameThickness.ToString(CultureInfo.InvariantCulture) +
                            "_vd" + verticalDividers.ToString(CultureInfo.InvariantCulture) +
                            "_dt" + dividerThickness.ToString(CultureInfo.InvariantCulture) +
                            "_fm" + frameMaterialId.ToString(CultureInfo.InvariantCulture) +
                            "_fc" + FormatColorForAssetPath(frameColor) +
                            "_gm" + glassMaterialId.ToString(CultureInfo.InvariantCulture) +
                            "_gc" + FormatColorForAssetPath(glassColor);
            return CreateBase(
                ProceduralVoxelKind.WindowFrame,
                name,
                "VoxScriptWindow",
                assetName,
                size,
                frameThickness,
                verticalDividers,
                dividerThickness,
                frameMaterialId,
                frameColor,
                glassMaterialId,
                glassColor);
        }

        public static ProceduralVoxelDefinition CreateDoorFrame(
            string name,
            Vector3Int size,
            int frameThickness,
            byte frameMaterialId,
            Color32 frameColor)
        {
            var assetName = "doorframe_" + FormatVector3Int(size) +
                            "_ft" + frameThickness.ToString(CultureInfo.InvariantCulture) +
                            "_fm" + frameMaterialId.ToString(CultureInfo.InvariantCulture) +
                            "_fc" + FormatColorForAssetPath(frameColor);
            return CreateBase(
                ProceduralVoxelKind.DoorFrame,
                name,
                "VoxScriptDoorFrame",
                assetName,
                size,
                frameThickness,
                0,
                0,
                frameMaterialId,
                frameColor,
                0,
                default(Color32));
        }

        public static ProceduralVoxelDefinition CreateWalls(
            string name,
            Vector3Int size,
            int wallThickness,
            byte materialId,
            Color32 color,
            string sourceReference)
        {
            var sourceKey = StableHexHash(NormalizeAssetPath(sourceReference));
            var assetName = "walls_" + FormatVector3Int(size) +
                            "_t" + wallThickness.ToString(CultureInfo.InvariantCulture) +
                            "_m" + materialId.ToString(CultureInfo.InvariantCulture) +
                            "_c" + FormatColorForAssetPath(color) +
                            "_" + sourceKey;
            var definition = CreateBase(
                ProceduralVoxelKind.Walls,
                name,
                "VoxScriptWalls",
                assetName,
                size,
                0,
                0,
                0,
                materialId,
                color,
                0,
                default(Color32));
            definition.WallThickness = Mathf.Max(1, wallThickness);
            definition.CacheKey += "::" + NormalizeAssetPath(sourceReference);
            return definition;
        }

        public static ProceduralVoxelDefinition CreatePolygonPrism(
            string name,
            Vector3Int size,
            Vector2[] polygonVertices,
            byte materialId,
            Color32 color,
            int extrude)
        {
            var shapeKey = string.Join(
                ";",
                (polygonVertices ?? Array.Empty<Vector2>())
                .Select(vertex =>
                    vertex.x.ToString("0.###", CultureInfo.InvariantCulture) + "," +
                    vertex.y.ToString("0.###", CultureInfo.InvariantCulture)));
            var hash = StableHexHash(
                FormatVector3Int(size) + "|" +
                extrude.ToString(CultureInfo.InvariantCulture) + "|" +
                materialId.ToString(CultureInfo.InvariantCulture) + "|" +
                FormatColorForAssetPath(color) + "|" +
                shapeKey);
            var assetName = "voxagon_" + FormatVector3Int(size) +
                            "_e" + extrude.ToString(CultureInfo.InvariantCulture) +
                            "_m" + materialId.ToString(CultureInfo.InvariantCulture) +
                            "_c" + FormatColorForAssetPath(color) +
                            "_" + hash;
            var definition = CreateBase(
                ProceduralVoxelKind.PolygonPrism,
                name,
                "Voxagon",
                assetName,
                size,
                0,
                0,
                0,
                materialId,
                color,
                0,
                default(Color32));
            definition.PolygonVertices = polygonVertices ?? Array.Empty<Vector2>();
            definition.CacheKey += "::" + shapeKey;
            return definition;
        }

        private static ProceduralVoxelDefinition CreateBase(
            ProceduralVoxelKind kind,
            string name,
            string category,
            string assetName,
            Vector3Int size,
            int frameThickness,
            int verticalDividers,
            int dividerThickness,
            byte primaryMaterialId,
            Color32 primaryColor,
            byte secondaryMaterialId,
            Color32 secondaryColor)
        {
            var sanitizedAssetName = SanitizeAssetFileName(assetName);
            return new ProceduralVoxelDefinition
            {
                Kind = kind,
                Name = SanitizeObjectName(string.IsNullOrWhiteSpace(name) ? kind.ToString() : name),
                Category = SanitizeAssetFileName(category),
                AssetName = sanitizedAssetName,
                CacheKey = category + "::" + sanitizedAssetName,
                Size = MaxVector3Int(Vector3Int.one, size),
                FrameThickness = frameThickness,
                VerticalDividers = verticalDividers,
                DividerThickness = dividerThickness,
                PrimaryMaterialId = primaryMaterialId,
                PrimaryColor = primaryColor,
                SecondaryMaterialId = secondaryMaterialId,
                SecondaryColor = secondaryColor
            };
        }
    }
}
#endif
