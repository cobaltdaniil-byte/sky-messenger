package com.sky.messenger.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.MotionEvent
import android.view.View
import kotlin.math.max
import kotlin.math.min

/** Round, custom-drawn transport button so play/pause glyphs stay optically centered. */
internal class SkyVoicePlayPauseButton(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val circlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val glyphPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        style = Paint.Style.FILL
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val path = Path()
    private var accentColor: Int = Color.rgb(43, 125, 219)
    private var playing = false
    private var loading = false

    init {
        isClickable = true
        isFocusable = true
        contentDescription = "Воспроизвести голосовое сообщение"
    }

    fun setAccentColor(color: Int) {
        accentColor = color
        invalidate()
    }

    fun setPlaying(value: Boolean) {
        playing = value
        loading = false
        contentDescription = if (value) "Пауза голосового сообщения" else "Воспроизвести голосовое сообщение"
        invalidate()
    }

    fun setLoading(value: Boolean) {
        loading = value
        if (value) contentDescription = "Загружаем голосовое сообщение"
        else contentDescription = if (playing) "Пауза голосового сообщения" else "Воспроизвести голосовое сообщение"
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val desired = (48f * density).toInt()
        setMeasuredDimension(
            resolveSize(desired, widthMeasureSpec),
            resolveSize(desired, heightMeasureSpec),
        )
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val centerX = width / 2f
        val centerY = height / 2f
        val radius = min(width, height) * 0.47f
        circlePaint.color = accentColor
        circlePaint.style = Paint.Style.FILL
        canvas.drawCircle(centerX, centerY, radius, circlePaint)

        val unit = min(width, height).toFloat()
        if (loading) {
            val dotRadius = unit * 0.045f
            val gap = unit * 0.14f
            for (index in -1..1) {
                canvas.drawCircle(centerX + index * gap, centerY, dotRadius, glyphPaint)
            }
        } else if (playing) {
            val barWidth = unit * 0.105f
            val gap = unit * 0.105f
            val barHeight = unit * 0.34f
            val totalWidth = barWidth * 2f + gap
            val left = centerX - totalWidth / 2f
            val corner = barWidth / 2f
            canvas.drawRoundRect(
                RectF(left, centerY - barHeight, left + barWidth, centerY + barHeight),
                corner, corner, glyphPaint,
            )
            val secondLeft = left + barWidth + gap
            canvas.drawRoundRect(
                RectF(secondLeft, centerY - barHeight, secondLeft + barWidth, centerY + barHeight),
                corner, corner, glyphPaint,
            )
        } else {
            // The triangle's centroid, not its bounding box, is placed at the circle center.
            val left = centerX - unit * 0.22f
            val tip = centerX + unit * 0.44f
            val halfHeight = unit * 0.34f
            path.reset()
            path.moveTo(left, centerY - halfHeight)
            path.lineTo(tip, centerY)
            path.lineTo(left, centerY + halfHeight)
            path.close()
            canvas.drawPath(path, glyphPaint)
        }

        if (isPressed) {
            circlePaint.color = Color.argb(24, 0, 0, 0)
            canvas.drawCircle(centerX, centerY, radius, circlePaint)
        }
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }
}

/** Full-width waveform track with a draggable playhead and tap-to-seek support. */
internal class SkyVoiceWaveformView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val playedPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val playheadPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private var samples: List<Int> = List(56) { 24 + ((it * 17) % 61) }
    private var progress = 0f
    private var dragging = false
    private var progressBeforeDrag = 0f
    var onSeekRequested: ((Float) -> Unit)? = null

    init {
        isClickable = true
        isFocusable = true
        contentDescription = "Звуковая дорожка. Нажмите или перетащите для перемотки."
    }

    fun setColors(playedColor: Int, remainingColor: Int) {
        playedPaint.color = playedColor
        barPaint.color = remainingColor
        playheadPaint.color = playedColor
        invalidate()
    }

    fun setSamples(values: List<Int>) {
        samples = values.take(120).map { it.coerceIn(8, 100) }
            .ifEmpty { List(56) { 24 + ((it * 17) % 61) } }
        invalidate()
    }

    fun setProgress(value: Float) {
        progress = if (value.isFinite()) value.coerceIn(0f, 1f) else 0f
        invalidate()
    }

    fun currentProgress(): Float = progress

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val desiredHeight = (38f * density).toInt()
        setMeasuredDimension(
            resolveSize(suggestedMinimumWidth, widthMeasureSpec),
            resolveSize(desiredHeight, heightMeasureSpec),
        )
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (width <= 0 || height <= 0 || samples.isEmpty()) return
        val unit = density
        val spacing = 1.65f * unit
        val minBarWidth = 1.7f * unit
        val maxBarWidth = 2.7f * unit
        val count = min(samples.size, max(12, (width / (minBarWidth + spacing)).toInt()))
        val totalSpacing = spacing * (count - 1)
        val barWidth = ((width - totalSpacing) / count).coerceIn(minBarWidth, maxBarWidth)
        val fullWidth = barWidth * count + spacing * (count - 1)
        val startX = (width - fullWidth) / 2f
        val centerY = height / 2f
        val maximumHeight = height * 0.78f
        val minimumHeight = max(3f * unit, height * 0.13f)
        val radius = barWidth / 2f

        for (index in 0 until count) {
            val sampleIndex = if (count <= 1) 0 else
                ((index.toFloat() / (count - 1)) * (samples.size - 1)).toInt()
            val strength = (samples[sampleIndex].coerceIn(8, 100) / 100f)
            val barHeight = (minimumHeight + strength * (maximumHeight - minimumHeight))
                .coerceAtMost(maximumHeight)
            val left = startX + index * (barWidth + spacing)
            val rect = RectF(left, centerY - barHeight / 2f, left + barWidth, centerY + barHeight / 2f)
            val fraction = (index + 0.5f) / count
            canvas.drawRoundRect(rect, radius, radius, if (fraction <= progress) playedPaint else barPaint)
        }

        val playheadX = (progress * width).coerceIn(0f, width.toFloat())
        canvas.drawCircle(playheadX, centerY, 3.4f * unit, playheadPaint)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!isEnabled || onSeekRequested == null) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                dragging = true
                progressBeforeDrag = progress
                parent?.requestDisallowInterceptTouchEvent(true)
                updateFromTouch(event.x)
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                if (!dragging) return false
                updateFromTouch(event.x)
                return true
            }
            MotionEvent.ACTION_UP -> {
                if (!dragging) return false
                updateFromTouch(event.x)
                dragging = false
                onSeekRequested?.invoke(progress)
                parent?.requestDisallowInterceptTouchEvent(false)
                performClick()
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                if (!dragging) return false
                dragging = false
                setProgress(progressBeforeDrag)
                parent?.requestDisallowInterceptTouchEvent(false)
                return true
            }
        }
        return true
    }

    private fun updateFromTouch(x: Float) {
        setProgress(x / width.coerceAtLeast(1).toFloat())
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }
}
