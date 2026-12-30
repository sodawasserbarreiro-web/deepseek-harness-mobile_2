package com.dshmobile.app;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 轻量纯 Java JSON 解析器（对象/数组/字符串/数字/布尔/null），不依赖 org.json。 */
public final class MiniJson {
    private MiniJson() {
    }

    public static Object parse(String text) {
        if (text == null) throw new IllegalArgumentException("JSON 字符串为空");
        Parser p = new Parser(text);
        Object value = p.readValue();
        p.skipWhitespace();
        if (p.pos != text.length()) throw p.error("多余尾部字符");
        return value;
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> asObject(Object value) {
        return value instanceof Map ? (Map<String, Object>) value : null;
    }

    @SuppressWarnings("unchecked")
    public static List<Object> asArray(Object value) {
        return value instanceof List ? (List<Object>) value : null;
    }

    public static String string(Map<String, Object> obj, String key) {
        if (obj == null) return null;
        Object v = obj.get(key);
        return v instanceof String ? (String) v : null;
    }

    private static final class Parser {
        final String text;
        int pos;

        Parser(String text) {
            this.text = text;
        }

        void skipWhitespace() {
            while (pos < text.length()) {
                char c = text.charAt(pos);
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r') pos++;
                else break;
            }
        }

        Object readValue() {
            skipWhitespace();
            if (pos >= text.length()) throw error("意外结束");
            char c = text.charAt(pos);
            switch (c) {
                case '{': return readObject();
                case '[': return readArray();
                case '"': return readString();
                case 't': expect("true"); return Boolean.TRUE;
                case 'f': expect("false"); return Boolean.FALSE;
                case 'n': expect("null"); return null;
                default:
                    if (c == '-' || (c >= '0' && c <= '9')) return readNumber();
                    throw error("无法解析值");
            }
        }

        private Map<String, Object> readObject() {
            Map<String, Object> map = new LinkedHashMap<>();
            pos++;
            skipWhitespace();
            if (peek('}')) {
                pos++;
                return map;
            }
            while (true) {
                skipWhitespace();
                if (!peek('"')) throw error("对象键必须是字符串");
                String key = readString();
                skipWhitespace();
                if (!peek(':')) throw error("缺少冒号");
                pos++;
                map.put(key, readValue());
                skipWhitespace();
                if (peek('}')) {
                    pos++;
                    return map;
                }
                if (!peek(',')) throw error("对象缺少逗号");
                pos++;
            }
        }

        private List<Object> readArray() {
            List<Object> list = new ArrayList<>();
            pos++;
            skipWhitespace();
            if (peek(']')) {
                pos++;
                return list;
            }
            while (true) {
                list.add(readValue());
                skipWhitespace();
                if (peek(']')) {
                    pos++;
                    return list;
                }
                if (!peek(',')) throw error("数组缺少逗号");
                pos++;
            }
        }

        private String readString() {
            pos++;
            StringBuilder sb = new StringBuilder();
            while (pos < text.length()) {
                char c = text.charAt(pos++);
                if (c == '"') return sb.toString();
                if (c != '\\') {
                    sb.append(c);
                    continue;
                }
                if (pos >= text.length()) throw error("转义未结束");
                char esc = text.charAt(pos++);
                switch (esc) {
                    case '"': sb.append('"'); break;
                    case '\\': sb.append('\\'); break;
                    case '/': sb.append('/'); break;
                    case 'b': sb.append('\b'); break;
                    case 'f': sb.append('\f'); break;
                    case 'n': sb.append('\n'); break;
                    case 'r': sb.append('\r'); break;
                    case 't': sb.append('\t'); break;
                    case 'u':
                        if (pos + 4 > text.length()) throw error("unicode 转义过短");
                        try {
                            sb.append((char) Integer.parseInt(text.substring(pos, pos + 4), 16));
                        } catch (NumberFormatException e) {
                            throw error("非法 unicode 转义");
                        }
                        pos += 4;
                        break;
                    default: throw error("未知转义 \\" + esc);
                }
            }
            throw error("字符串未闭合");
        }

        private Object readNumber() {
            int start = pos;
            if (peek('-')) pos++;
            while (pos < text.length() && text.charAt(pos) >= '0' && text.charAt(pos) <= '9') pos++;
            boolean decimal = false;
            if (peek('.')) {
                decimal = true;
                pos++;
                while (pos < text.length() && text.charAt(pos) >= '0' && text.charAt(pos) <= '9') pos++;
            }
            if (peek('e') || peek('E')) {
                decimal = true;
                pos++;
                if (peek('+') || peek('-')) pos++;
                while (pos < text.length() && text.charAt(pos) >= '0' && text.charAt(pos) <= '9') pos++;
            }
            String token = text.substring(start, pos);
            try {
                return decimal ? (Object) Double.valueOf(token) : (Object) Long.valueOf(token);
            } catch (NumberFormatException e) {
                throw error("非法数字 " + token);
            }
        }

        private void expect(String token) {
            if (!text.startsWith(token, pos)) throw error("期望 " + token);
            pos += token.length();
        }

        private boolean peek(char c) {
            return pos < text.length() && text.charAt(pos) == c;
        }

        IllegalArgumentException error(String message) {
            return new IllegalArgumentException("JSON 解析错误 @" + pos + ": " + message);
        }
    }
}
