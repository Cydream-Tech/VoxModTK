#if UNITY_EDITOR
using System;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using UnityEngine;

// XML attributes and tags, scalar/vector/color parsing, and script parameter defaults.
public partial class TeardownSceneModImporterWindow
{
    private static string TryReadStringDefaultFromScript(string scriptText, string parameterName, string fallback)
    {
        var match = Regex.Match(
            scriptText ?? "",
            @"GetString\s*\(\s*""" + Regex.Escape(parameterName) + @"""\s*,\s*""([^""]+)""",
            RegexOptions.IgnoreCase);
        return match.Success ? match.Groups[1].Value : fallback;
    }

    private static int TryReadIntDefaultFromScript(string scriptText, string parameterName, int fallback)
    {
        var match = Regex.Match(
            scriptText ?? "",
            @"GetInt\s*\(\s*""" + Regex.Escape(parameterName) + @"""\s*,\s*([-+]?\d+)",
            RegexOptions.IgnoreCase);
        return match.Success && int.TryParse(match.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value)
            ? value
            : fallback;
    }

    private static int ParseInt(string value, int fallback)
    {
        if (int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var intResult))
            return intResult;

        return float.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var floatResult)
            ? Mathf.RoundToInt(floatResult)
            : fallback;
    }

    private static Vector3 ParseScale(string value)
    {
        var parts = SplitNumbers(value);
        if (parts.Length == 1 && TryParseFloat(parts[0], out var uniform))
            return Vector3.one * uniform;
        return ParseVector3(value, Vector3.one);
    }

    private static Vector3 ParseVector3(string value, Vector3 fallback)
    {
        var parts = SplitNumbers(value);
        if (parts.Length == 1 && TryParseFloat(parts[0], out var uniform))
            return Vector3.one * uniform;
        if (parts.Length < 3)
            return fallback;

        return TryParseFloat(parts[0], out var x) &&
               TryParseFloat(parts[1], out var y) &&
               TryParseFloat(parts[2], out var z)
            ? new Vector3(x, y, z)
            : fallback;
    }

    private static Vector3Int ParseVector3Int(string value, Vector3Int fallback)
    {
        var parts = SplitNumbers(value);
        if (parts.Length == 1 && TryParseFloat(parts[0], out var uniform))
            return Vector3Int.RoundToInt(Vector3.one * uniform);

        if (parts.Length < 3)
            return fallback;

        return TryParseFloat(parts[0], out var x) &&
               TryParseFloat(parts[1], out var y) &&
               TryParseFloat(parts[2], out var z)
            ? Vector3Int.RoundToInt(new Vector3(x, y, z))
            : fallback;
    }

    private static bool TryParseVector2(string value, out Vector2 result)
    {
        result = Vector2.zero;
        var parts = SplitNumbers(value);
        if (parts.Length < 2 ||
            !TryParseFloat(parts[0], out var x) ||
            !TryParseFloat(parts[1], out var y))
            return false;

        result = new Vector2(x, y);
        return true;
    }

    private static Color ParseColor(string value)
    {
        var parts = SplitNumbers(value);
        if (parts.Length < 3)
            return Color.white;

        return TryParseFloat(parts[0], out var r) &&
               TryParseFloat(parts[1], out var g) &&
               TryParseFloat(parts[2], out var b)
            ? new Color(r, g, b, 1f)
            : Color.white;
    }

    private static Color32 ParseColor32(string value, Color32 fallback)
    {
        var parts = SplitNumbers(value);
        if (parts.Length < 3)
            return fallback;

        return TryParseFloat(parts[0], out var r) &&
               TryParseFloat(parts[1], out var g) &&
               TryParseFloat(parts[2], out var b)
            ? new Color32(ToColorByte(r), ToColorByte(g), ToColorByte(b), 255)
            : fallback;
    }

    private static bool TryParseFloat(string value, out float result)
    {
        return float.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out result);
    }

    private static string[] SplitNumbers(string value)
    {
        return (value ?? "")
            .Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
    }

    private static string GetAttribute(XElement element, string attributeName, string fallback)
    {
        return element?.Attribute(attributeName)?.Value ?? fallback;
    }

    private static bool? GetBoolAttribute(XElement element, string attributeName)
    {
        var value = element?.Attribute(attributeName)?.Value;
        if (string.IsNullOrWhiteSpace(value))
            return null;

        value = value.Trim();
        if (string.Equals(value, "true", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(value, "1", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(value, "yes", StringComparison.OrdinalIgnoreCase))
            return true;

        if (string.Equals(value, "false", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(value, "0", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(value, "no", StringComparison.OrdinalIgnoreCase))
            return false;

        return null;
    }

    private static bool HasTeardownTagInSelfOrAncestors(XElement element, string tagName)
    {
        for (var current = element; current != null; current = current.Parent)
        {
            if (HasTeardownTag(current, tagName))
                return true;
        }

        return false;
    }

    private static bool HasTeardownTag(XElement element, string tagName)
    {
        if (element == null || string.IsNullOrWhiteSpace(tagName))
            return false;

        var tags = GetAttribute(element, "tags", "");
        if (string.IsNullOrWhiteSpace(tags))
            return false;

        foreach (var token in tags.Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var key = token;
            var equalsIndex = key.IndexOf('=');
            if (equalsIndex >= 0)
                key = key.Substring(0, equalsIndex);

            if (string.Equals(key, tagName, StringComparison.OrdinalIgnoreCase))
                return true;
        }

        return false;
    }

    private static XDocument LoadXmlDocument(string xmlAssetPath)
    {
        return XDocument.Load(ToAbsolutePath(xmlAssetPath));
    }
}
#endif
